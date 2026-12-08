#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use tauri::Manager;
use std::{path::PathBuf, process::{Command,Stdio},io::Write};
fn resource(app:&tauri::AppHandle)->Result<PathBuf,String>{
    app.path().resource_dir().map(|p|p.join("payload")).map_err(|e|e.to_string())
}
#[tauri::command]
fn component()-> &'static str {env!("TD_COMPONENT")}
#[tauri::command]
async fn local_action(app:tauri::AppHandle, window:tauri::WebviewWindow, action:String, input:serde_json::Value)->Result<serde_json::Value,String>{
    if window.label()!="main" {return Err("Local control is restricted to the desktop window".into())}
    let dir=resource(&app)?;
    let name=if cfg!(windows){"node.exe"}else{"node"};
    let mut child=Command::new(dir.join("runtime").join(if cfg!(target_arch="aarch64"){"arm64"}else{"x64"}).join(name))
        .arg(dir.join("control.cjs")).arg(action).current_dir(&dir)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e|e.to_string())?;
    child.stdin.take().ok_or("Unable to open control input")?.write_all(input.to_string().as_bytes()).map_err(|e|e.to_string())?;
    let output=child.wait_with_output().map_err(|e|e.to_string())?;
    if !output.status.success(){return Err(String::from_utf8_lossy(&output.stderr).trim().to_string())}
    serde_json::from_slice(&output.stdout).map_err(|e|e.to_string())
}
#[tauri::command]
fn open_operations(app:tauri::AppHandle,window:tauri::WebviewWindow,url:String)->Result<(),String>{
    if window.label()!="main" {return Err("Local control is restricted to the desktop window".into())}
    if env!("TD_COMPONENT")!="client" {return Err("Only TD Client opens the operational interface".into())}
    let parsed=tauri::Url::parse(&url).map_err(|e|e.to_string())?;
    if parsed.scheme()!="https" || !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none(){return Err("Use the configured HTTPS address".into())}
    if let Some(w)=app.get_webview_window("operations"){w.set_focus().map_err(|e|e.to_string())?;return Ok(())}
    tauri::WebviewWindowBuilder::new(&app,"operations",tauri::WebviewUrl::External(parsed))
        .title("Transport Desk").inner_size(1200.0,850.0).build().map_err(|e|e.to_string())?;
    Ok(())
}
fn main(){
    tauri::Builder::default().invoke_handler(tauri::generate_handler![component,local_action,open_operations])
    .run(tauri::generate_context!()).expect("Transport Desk failed to start");
}
