//! 内置终端：每个标签页对应一个伪终端，输出以原始字节经 Channel 推给 xterm.js。

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{LazyLock, Mutex};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::Emitter;

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

static SESSIONS: LazyLock<Mutex<HashMap<u32, PtySession>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_ID: AtomicU32 = AtomicU32::new(1);

fn default_shell() -> CommandBuilder {
    #[cfg(windows)]
    {
        let shell = if which("pwsh.exe") { "pwsh.exe" } else { "powershell.exe" };
        let mut cmd = CommandBuilder::new(shell);
        cmd.arg("-NoLogo");
        cmd
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        let mut cmd = CommandBuilder::new(shell);
        // 登录 shell 才会读到 ~/.zprofile 等里配置的 PATH（GUI 进程本身拿不到）
        cmd.arg("-l");
        cmd
    }
}

#[cfg(windows)]
fn which(program: &str) -> bool {
    std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).any(|dir| dir.join(program).is_file()))
        .unwrap_or(false)
}

#[tauri::command]
pub fn pty_spawn<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    cwd: Option<String>,
    command: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel,
) -> Result<u32, String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("无法创建终端: {e}"))?;

    let mut cmd = default_shell();
    let home = crate::config::get_home_dir();
    let dir = cwd
        .as_deref()
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_dir())
        .unwrap_or(home);
    cmd.cwd(dir);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    // 登录 shell 会继承用户配置里的 NO_COLOR / FORCE_COLOR=0，
    // agy 等 TUI 看到就退回单色。内置终端支持真彩色，不该被关掉。
    cmd.env_remove("NO_COLOR");
    cmd.env_remove("FORCE_COLOR");

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("无法启动 shell: {e}"))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("无法读取终端输出: {e}"))?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("无法写入终端: {e}"))?;

    if let Some(command) = command.filter(|c| !c.trim().is_empty()) {
        let _ = writer.write_all(format!("{command}\r").as_bytes());
    }

    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    SESSIONS.lock().map_err(|e| e.to_string())?.insert(
        id,
        PtySession {
            master: pair.master,
            writer,
            child,
        },
    );

    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if on_data
                        .send(InvokeResponseBody::Raw(buf[..n].to_vec()))
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
        if let Ok(mut sessions) = SESSIONS.lock() {
            if let Some(mut session) = sessions.remove(&id) {
                let _ = session.child.kill();
            }
        }
        let _ = app.emit("pty-exit", id);
    });

    Ok(id)
}

#[tauri::command]
pub fn pty_write(id: u32, data: Vec<u8>) -> Result<(), String> {
    let mut sessions = SESSIONS.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&id).ok_or("终端已关闭")?;
    session.writer.write_all(&data).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = SESSIONS.lock().map_err(|e| e.to_string())?;
    let session = sessions.get(&id).ok_or("终端已关闭")?;
    session
        .master
        .resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_kill(id: u32) -> Result<(), String> {
    let session = SESSIONS.lock().map_err(|e| e.to_string())?.remove(&id);
    if let Some(mut session) = session {
        let _ = session.child.kill();
    }
    Ok(())
}
