#![allow(dead_code)]

mod agent_paths;
mod codex_rollout_file;
mod codex_state_db;
mod commands;
mod config;
mod error;
mod kimi_session;
mod services;
#[doc(hidden)]
pub mod session_manager;
mod settings;
mod sync_utils;
#[cfg(test)]
mod test_support;

// 会话解析器通过 `crate::codex_config::…` 这类路径引用各 agent 的目录配置
pub(crate) use agent_paths::{
    agy_config, codebuddy_config, codex_config, copilot_config, dsh_config, gemini_config,
    grok_config, hermes_config, kimi_config, mcode_config, omp_config, openclaw_config,
    opencode_config, pi_config, workbuddy_config, zcode_config,
};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            commands::session_manager::list_sessions,
            commands::session_manager::get_usage_stats,
            commands::session_manager::list_model_pricing,
            commands::session_manager::save_model_pricing,
            commands::session_manager::import_model_pricing,
            commands::session_manager::delete_model_pricing,
            commands::session_manager::fetch_models_dev,
            commands::session_manager::sync_session_index,
            commands::session_manager::cancel_session_content_search,
            commands::session_manager::search_session_content,
            commands::session_manager::clear_session_index,
            commands::session_manager::get_session_messages,
            commands::session_manager::stream_session_messages,
            commands::session_manager::get_session_block_content,
            commands::session_manager::get_session_image,
            commands::session_manager::reveal_session_path,
            commands::session_manager::launch_session_terminal,
            commands::session_manager::delete_session,
            commands::session_manager::delete_sessions,
            commands::session_manager::export_session_markdown,
            commands::session_manager::write_handoff_file,
            commands::app::list_agents,
            commands::app::get_settings,
            commands::app::save_settings,
            commands::app::get_platform,
            commands::app::path_exists,
            commands::app::create_directory,
            commands::pty::pty_spawn,
            commands::pty::pty_write,
            commands::pty::pty_resize,
            commands::pty::pty_kill,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
