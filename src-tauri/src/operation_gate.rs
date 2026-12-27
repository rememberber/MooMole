//! Coordination only: never interfere with Mole CLI commands or their prompts.
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct State {
    active: usize,
    updating: bool,
}

#[derive(Clone, Default)]
pub struct OperationGate(Arc<Mutex<State>>);

pub struct Permit {
    gate: OperationGate,
    update: bool,
}

impl OperationGate {
    pub fn operation(&self) -> Result<Permit, String> {
        let mut state = self.0.lock().map_err(|_| "Operation state unavailable")?;
        if state.updating {
            return Err("MooMole is preparing a restart update. Please wait.".into());
        }
        state.active += 1;
        Ok(Permit {
            gate: self.clone(),
            update: false,
        })
    }

    pub fn update(&self) -> Result<Permit, String> {
        let mut state = self.0.lock().map_err(|_| "Operation state unavailable")?;
        if state.updating || state.active != 0 {
            return Err(
                "A Mole task or scan is still running. Wait for it to finish before restarting."
                    .into(),
            );
        }
        state.updating = true;
        Ok(Permit {
            gate: self.clone(),
            update: true,
        })
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        if let Ok(mut state) = self.gate.0.lock() {
            if self.update {
                state.updating = false;
            } else {
                state.active -= 1;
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
        assert!(gate.update().is_err());
        drop(a);
        assert!(gate.update().is_err());
        drop(b);
        let update = gate.update().unwrap();
        assert!(gate.operation().is_err());
        assert!(gate.update().is_err());
        drop(update);
        assert!(gate.operation().is_ok());
    }
}
