use std::ffi::OsString;
use std::path::Path;

/// 以临时目录作为 `AGENT_SESSIONS_TEST_HOME`，drop 时恢复原值。
pub(crate) struct TestHome {
    previous: Option<OsString>,
    dir: tempfile::TempDir,
}

impl TestHome {
    pub(crate) fn new() -> Self {
        let dir = tempfile::tempdir().expect("create test home");
        let previous = std::env::var_os("AGENT_SESSIONS_TEST_HOME");
        std::env::set_var("AGENT_SESSIONS_TEST_HOME", dir.path());
        Self { previous, dir }
    }

    pub(crate) fn path(&self) -> &Path {
        self.dir.path()
    }
}

impl Drop for TestHome {
    fn drop(&mut self) {
        match self.previous.take() {
            Some(value) => std::env::set_var("AGENT_SESSIONS_TEST_HOME", value),
            None => std::env::remove_var("AGENT_SESSIONS_TEST_HOME"),
        }
    }
}
