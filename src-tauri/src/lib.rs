use std::sync::Mutex;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::Manager;

const SERVICE_NAME: &str = "dev.veylo.app";

/// Fallback in-memory map used only on targets without `keyring` (Android/iOS)
/// until platform Keystore / Keychain plugins are wired during mobile build.
#[derive(Default)]
struct FallbackSecrets(#[allow(dead_code)] Mutex<std::collections::HashMap<String, String>>);

fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 128 {
        return Err("Invalid secret key length".into());
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_' | '.'))
    {
        return Err("Invalid characters in secret key".into());
    }
    Ok(())
}

#[tauri::command]
fn secret_set(
    key: String,
    value: String,
    fallback: tauri::State<'_, FallbackSecrets>,
) -> Result<(), String> {
    validate_key(&key)?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = fallback;
        let entry = keyring::Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
        entry.set_password(&value).map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let mut map = fallback.0.lock().map_err(|_| "Lock poisoned".to_string())?;
        map.insert(key, value);
        Ok(())
    }
}

#[tauri::command]
fn secret_get(
    key: String,
    fallback: tauri::State<'_, FallbackSecrets>,
) -> Result<Option<String>, String> {
    validate_key(&key)?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = fallback;
        let entry = keyring::Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(pw) => Ok(Some(pw)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let map = fallback.0.lock().map_err(|_| "Lock poisoned".to_string())?;
        Ok(map.get(&key).cloned())
    }
}

#[tauri::command]
fn secret_delete(
    key: String,
    fallback: tauri::State<'_, FallbackSecrets>,
) -> Result<(), String> {
    validate_key(&key)?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = fallback;
        let entry = keyring::Entry::new(SERVICE_NAME, &key).map_err(|e| e.to_string())?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let mut map = fallback.0.lock().map_err(|_| "Lock poisoned".to_string())?;
        map.remove(&key);
        Ok(())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .manage(FallbackSecrets::default())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            secret_set,
            secret_get,
            secret_delete
        ]);

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.setup(|app| {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_title("Veylo");
        }
        Ok(())
    });

    builder
        .run(tauri::generate_context!())
        .expect("error while running Veylo");
}

#[cfg(test)]
mod tests {
    use super::validate_key;

    #[test]
    fn accepts_valid_account_keys() {
        assert!(validate_key("token:abc-123_def.456").is_ok());
    }

    #[test]
    fn rejects_empty_or_unsafe_keys() {
        assert!(validate_key("").is_err());
        assert!(validate_key("../etc/passwd").is_err());
        assert!(validate_key("bad key!").is_err());
    }
}
