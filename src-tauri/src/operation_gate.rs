//! Coordination only: never interfere with Mole CLI commands or their prompts.
use std::sync::{Arc, Mutex};
use tauri::State as TauriState;

#[derive(Default)]
struct State {
    active: usize,
    updating: bool,
    closing: bool,
    exclusive: bool,
}

#[derive(Clone, Default)]
pub struct OperationGate(Arc<Mutex<State>>);

pub struct Permit {
    gate: OperationGate,
    update: bool,
    exclusive: bool,
}

impl OperationGate {
    pub fn operation(&self) -> Result<Permit, String> {
        let mut state = self.0.lock().map_err(|_| "Operation state unavailable")?;
        if state.updating || state.closing || state.exclusive {
            return Err("MooMole is preparing to close or restart. Please wait.".into());
        }
        state.active += 1;
        Ok(Permit {
            gate: self.clone(),
            update: false,
            exclusive: false,
        })
    }

    pub fn exclusive_operation(&self) -> Result<Permit, String> {
        let mut state = self.0.lock().map_err(|_| "Operation state unavailable")?;
        if state.updating || state.closing || state.active != 0 || state.exclusive {
            return Err(
                "Finish all Mole tasks and scans before updating the standalone CLI.".into(),
            );
        }
        state.active = 1;
        state.exclusive = true;
        Ok(Permit {
            gate: self.clone(),
            update: false,
            exclusive: true,
        })
    }

    pub fn update(&self) -> Result<Permit, String> {
        let mut state = self.0.lock().map_err(|_| "Operation state unavailable")?;
        if state.updating || state.active != 0 || state.closing {
            return Err(
                "A Mole task or scan is still running. Wait for it to finish before restarting."
                    .into(),
            );
        }
        state.updating = true;
        Ok(Permit {
            gate: self.clone(),
            update: true,
            exclusive: false,
        })
    }

    pub fn busy(&self) -> bool {
        self.0.lock().map_or(true, |s| s.active != 0)
    }

    /// Serialize exit with new operations. Only an already reserved native
    /// updater may perform the programmatic handoff; ordinary window close
    /// and Cmd-Q cannot interrupt work or update preparation.
    pub fn begin_close(&self, updater_exit: bool) -> bool {
        self.0.lock().is_ok_and(|mut s| {
            if s.active != 0 || (s.updating && !updater_exit) {
                return false;
            }
            s.closing = true;
            true
        })
    }
}

#[tauri::command]
pub fn operation_busy(gate: TauriState<'_, OperationGate>) -> bool {
    gate.busy()
}

impl Drop for Permit {
    fn drop(&mut self) {
        if let Ok(mut state) = self.gate.0.lock() {
            if self.update {
                state.updating = false;
            } else {
                state.active -= 1;
                if self.exclusive {
                    state.exclusive = false;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_and_update_are_mutually_exclusive() {
        let gate = OperationGate::default();
        let a = gate.operation().unwrap();
        let b = gate.operation().unwrap();
        assert!(gate.busy());
        assert!(gate.update().is_err());
        assert!(!gate.begin_close(false));
        assert!(!gate.begin_close(true));
        drop(a);
        assert!(gate.update().is_err());
        drop(b);
        assert!(!gate.busy());
        let update = gate.update().unwrap();
        assert!(gate.operation().is_err());
        assert!(gate.update().is_err());
        assert!(!gate.begin_close(false));
        drop(update);
        assert!(gate.operation().is_ok());
    }
    #[test]
    fn standalone_cli_update_is_exclusive_and_does_not_leave_gate_locked() {
        let gate = OperationGate::default();
        let query = gate.operation().unwrap();
        assert!(gate.exclusive_operation().is_err());
        drop(query);
        let update = gate.exclusive_operation().unwrap();
        assert!(gate.busy());
        assert!(gate.operation().is_err());
        assert!(gate.update().is_err());
        assert!(!gate.begin_close(true));
        drop(update);
        assert!(gate.operation().is_ok());
    }

    #[test]
    fn shutdown_blocks_late_operations_and_allows_updater_handoff() {
        let gate = OperationGate::default();
        assert!(gate.begin_close(false));
        assert!(gate.operation().is_err());
        assert!(gate.update().is_err());
        let gate = OperationGate::default();
        let update = gate.update().unwrap();
        assert!(!gate.busy());
        assert!(!gate.begin_close(false));
        assert!(gate.begin_close(true));
        drop(update);
        assert!(gate.operation().is_err());
    }
}
