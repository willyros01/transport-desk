#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use tauri::Manager;
use std::{path::PathBuf, process::{Command,Stdio},io::Write,sync::{Arc,Mutex,atomic::{AtomicU64,Ordering}},time::Duration};
#[derive(Default)]
struct OperationsState(Arc<Mutex<Option<String>>>,Arc<AtomicU64>);
fn failed_operations(app:&tauri::AppHandle,message:&str,state:&Arc<Mutex<Option<String>>>){
    if let Ok(mut value)=state.lock(){*value=Some(message.to_string());}
    if let Some(w)=app.get_webview_window("operations"){let _=w.close();}
    if let Some(w)=app.get_webview_window("main"){let _=w.show();let _=w.set_focus();}
}
#[tauri::command]
fn operations_error(window:tauri::WebviewWindow,state:tauri::State<'_,OperationsState>)->Result<Option<String>,String>{
    if window.label()!="main"{return Err("Local control only".into())}
    Ok(state.0.lock().map_err(|e|e.to_string())?.take())
}
#[tauri::command]
fn close_operations(app:tauri::AppHandle,window:tauri::WebviewWindow,state:tauri::State<'_,OperationsState>)->Result<(),String>{
    if window.label()!="main"{return Err("Local control only".into())}
    state.1.fetch_add(1,Ordering::SeqCst);
    if let Some(w)=app.get_webview_window("operations"){let _=w.close();}
    let _=window.set_focus();Ok(())
}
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
async fn open_operations(app:tauri::AppHandle,window:tauri::WebviewWindow,url:String,state:tauri::State<'_,OperationsState>)->Result<String,String>{
    if window.label()!="main" {return Err("Local control is restricted to the desktop window".into())}
    if env!("TD_COMPONENT")!="client" {return Err("Only TD Client opens the operational interface".into())}
    // The caller cannot send an arbitrary URL: the installed service performs its own HTTPS preflight.
    let _=url;
    let checked=local_action(app.clone(),window.clone(),"operations-address".into(),serde_json::json!({})).await?;
    let address=checked.get("url").and_then(|v|v.as_str()).ok_or("No working Transport Desk address was found.")?;
    let parsed=tauri::Url::parse(address).map_err(|e|e.to_string())?;
    if parsed.scheme()!="https" || !parsed.username().is_empty() || parsed.password().is_some() || parsed.host_str().is_none(){return Err("Use the configured HTTPS address".into())}
    if let Some(w)=app.get_webview_window("operations"){w.set_focus().map_err(|e|e.to_string())?;return Ok(address.to_string())}
    let error=state.0.clone();
    let epoch=state.1.clone();let instance=epoch.fetch_add(1,Ordering::SeqCst)+1;
    let load_epoch=epoch.clone();
    if let Ok(mut value)=error.lock(){*value=None;}
    let generation=Arc::new(AtomicU64::new(0));
    let load_generation=generation.clone();
    let load_error=error.clone();
    let load_app=app.clone();
    let message=format!("Transport Desk could not load {}. Check TD Server, TD Client, network access and whether the TD root certificate is trusted on this computer. Then press Open Transport Desk again.",address);
    let load_message=message.clone();
    // Never present an empty external webview while navigation is pending.
    tauri::WebviewWindowBuilder::new(&app,"operations",tauri::WebviewUrl::External(parsed))
        .title("Transport Desk").inner_size(1200.0,850.0).visible(false)
        .on_page_load(move |w,payload|{
            match payload.event(){
                tauri::webview::PageLoadEvent::Started=>{
                    let sequence=load_generation.fetch_add(1,Ordering::SeqCst)+1;
                    let (g,a,e,m,v)=(load_generation.clone(),load_app.clone(),load_error.clone(),load_message.clone(),load_epoch.clone());
                    std::thread::spawn(move||{
                        std::thread::sleep(Duration::from_secs(20));
                        if v.load(Ordering::SeqCst)==instance&&g.load(Ordering::SeqCst)==sequence&&a.get_webview_window("operations").is_some(){failed_operations(&a,&m,&e);}
                    });
                }
                tauri::webview::PageLoadEvent::Finished=>{
                    if payload.url().as_str()=="about:blank"{return;}
                    load_generation.fetch_add(1,Ordering::SeqCst);
                    if payload.url().scheme()=="https"{let _=w.show();let _=w.set_focus();}
                    else if payload.url().as_str()!="about:blank"{failed_operations(&load_app,&load_message,&load_error);}
                }
            }
        }).build().map_err(|e|e.to_string())?;
    // Some webviews do not fire any navigation event at all for an unreachable initial page.
    let (a,e,g)=(app.clone(),error,generation);
    std::thread::spawn(move||{
        std::thread::sleep(Duration::from_secs(22));
        if epoch.load(Ordering::SeqCst)==instance&&g.load(Ordering::SeqCst)==0&&a.get_webview_window("operations").is_some(){failed_operations(&a,&message,&e);}
    });
    Ok(address.to_string())
}
fn main(){
    tauri::Builder::default().manage(OperationsState::default()).invoke_handler(tauri::generate_handler![component,local_action,open_operations,operations_error,close_operations])
    .run(tauri::generate_context!()).expect("Transport Desk failed to start");
}
