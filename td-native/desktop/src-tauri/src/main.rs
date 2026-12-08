#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use tauri::Manager;
use std::{path::PathBuf, process::{Command,Stdio},io::Write};
fn resource(app:&tauri::AppHandle)->Result<PathBuf,String>{
    app.path().resource_dir().map(|p|p.join("payload")).map_err(|e|e.to_string())
}
#[tauri::command]
fn component()-> &'static str {env!("TD_COMPONENT")}
#[tauri::command]
async fn local_action(app:tauri::AppHandle, action:String, input:serde_json::Value)->Result<serde_json::Value,String>{
    let dir=resource(&app)?;
    let name=if cfg!(windows){"node.exe"}else{"node"};
    let mut child=Command::new(dir.join("runtime").join(name))
        .arg(dir.join("control.cjs")).arg(action).current_dir(&dir)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e|e.to_string())?;
    child.stdin.take().ok_or("Unable to open control input")?.write_all(input.to_string().as_bytes()).map_err(|e|e.to_string())?;
    let output=child.wait_with_output().map_err(|e|e.to_string())?;
    if !output.status.success(){return Err(String::from_utf8_lossy(&output.stderr).trim().to_string())}
    serde_json::from_slice(&output.stdout).map_err(|e|e.to_string())
}
fn main(){
    tauri::Builder::default().invoke_handler(tauri::generate_handler![component,local_action])
    .run(tauri::generate_context!()).expect("Transport Desk failed to start");
}
