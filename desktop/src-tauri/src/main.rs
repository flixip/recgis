#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, File};
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use url::Url;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 后端进程句柄：窗口关闭时一起结束，免得留下一个占着端口的孤儿进程。
struct BackendProcess(Mutex<Option<Child>>);

fn free_port() -> u16 {
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|addr| addr.port())
        .unwrap_or(0)
}

fn port_open(port: u16) -> bool {
    let addr = format!("127.0.0.1:{port}");
    addr.parse()
        .ok()
        .and_then(|socket| TcpStream::connect_timeout(&socket, Duration::from_millis(250)).ok())
        .is_some()
}

fn app_data_dir() -> PathBuf {
    // 数据目录属于内部路径：沿用 minigis，升级/改名后现有工程与配置不迁移。
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("minigis")
}

/// 找后端 exe：安装后通常在 <安装目录>\backend\，开发时可用环境变量指过去。
fn find_backend() -> Option<PathBuf> {
    let exe = "minigis-backend.exe";
    if let Some(path) = std::env::var_os("MINIGIS_BACKEND_EXE") {
        let candidate = PathBuf::from(path);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(current) = std::env::current_exe() {
        if let Some(dir) = current.parent() {
            roots.push(dir.to_path_buf());
            roots.push(dir.join("resources"));
        }
    }
    for root in roots {
        for candidate in [root.join("backend").join(exe), root.join("resources").join("backend").join(exe)] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let resource_fallback = Path::new(r"C:\Program Files\recgis\backend").join(exe);
    if resource_fallback.is_file() {
        return Some(resource_fallback);
    }
    None
}

fn wait_backend(child: &mut Child, gis_port: u16, tiles_port: u16, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("后端进程提前退出：{status}"));
        }
        if port_open(gis_port) && port_open(tiles_port) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(format!("等待后端端口超时（gis={gis_port}, tiles={tiles_port}）"));
        }
        thread::sleep(Duration::from_millis(120));
    }
}

fn log_line(log_path: &Path, text: &str) {
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(log_path) {
        let _ = writeln!(file, "{text}");
    }
}

/// 用系统默认浏览器打开本机链接（只允许 http/https 且主机为本机回环地址）。
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|error| format!("无效链接：{error}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("只允许打开 http/https 链接".into());
    }
    if !matches!(parsed.host_str(), Some("127.0.0.1" | "localhost")) {
        return Err("只允许打开本机链接".into());
    }
    #[cfg(windows)]
    {
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &url])
            .spawn()
            .map_err(|error| format!("打开浏览器失败：{error}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
        Command::new(opener)
            .arg(&url)
            .spawn()
            .map_err(|error| format!("打开浏览器失败：{error}"))?;
        Ok(())
    }
}

fn main() {
    let data_dir = app_data_dir();
    let logs_dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&logs_dir);
    let log_path = logs_dir.join("desktop.log");
    let _ = File::create(&log_path);

    let mut backend_child: Option<Child> = None;
    let mut backend_error: Option<String> = None;
    let mut gis_port = 8001u16;
    let mut tiles_port = 8000u16;

    if let Some(backend) = find_backend() {
        gis_port = match free_port() {
            0 => 8001,
            port => port,
        };
        tiles_port = loop {
            let port = free_port();
            if port != 0 && port != gis_port {
                break port;
            }
        };
        let backend_out = File::create(logs_dir.join("backend.out.log")).ok();
        let backend_err = File::create(logs_dir.join("backend.err.log")).ok();

        let result = Command::new(&backend)
            .env("MINIGIS_HOME", &data_dir)
            .env("MINIGIS_PORT", gis_port.to_string())
            .env("MINIGIS_TILES_PORT", tiles_port.to_string())
            .env("PYTHONUNBUFFERED", "1")
            .current_dir(&data_dir)
            .stdin(Stdio::null())
            .stdout(backend_out.map(Stdio::from).unwrap_or_else(Stdio::null))
            .stderr(backend_err.map(Stdio::from).unwrap_or_else(Stdio::null))
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();

        match result {
            Ok(mut child) => {
                log_line(
                    &log_path,
                    &format!(
                        "[desktop] backend pid={} exe={} gis={} tiles={} data={}",
                        child.id(),
                        backend.display(),
                        gis_port,
                        tiles_port,
                        data_dir.display()
                    ),
                );
                match wait_backend(&mut child, gis_port, tiles_port, Duration::from_secs(45)) {
                    Ok(()) => {
                        log_line(&log_path, &format!("[desktop] backend ready http://127.0.0.1:{gis_port}/"));
                        backend_child = Some(child);
                    }
                    Err(message) => {
                        log_line(&log_path, &format!("[desktop] backend failed: {message}"));
                        let _ = child.kill();
                        backend_error = Some(message);
                    }
                }
            }
            Err(error) => {
                let message = format!("启动后端失败（{}）：{error}", backend.display());
                log_line(&log_path, &format!("[desktop] {message}"));
                backend_error = Some(message);
            }
        }
    } else {
        let message = "找不到 backend/minigis-backend.exe".to_string();
        log_line(&log_path, &format!("[desktop] {message}"));
        backend_error = Some(message);
    }

    let setup_log = log_path.clone();
    let run_log = log_path.clone();
    let app = tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(backend_child)))
        .invoke_handler(tauri::generate_handler![open_external])
        .setup(move |app| {
            let builder = if backend_error.is_none() {
                let url: Url = format!("http://127.0.0.1:{gis_port}/")
                    .parse()
                    .map_err(|err| format!("无效的本地地址：{err}"))?;
                let _ = &setup_log;
                WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                    .title("recgis")
                    /* 系统原生标题栏去掉，窗口按钮由工作台自己的标题栏提供，
                       免得两条标题栏叠在一起 */
                    .decorations(false)
                    .inner_size(1440.0, 900.0)
                    .min_inner_size(1024.0, 640.0)
                    .center()
            } else {
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("recgis")
                    .inner_size(720.0, 420.0)
                    .center()
            };
            builder.build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building recgis desktop");

    app.run(move |app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<BackendProcess>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        let pid = child.id();
                        let _ = child.kill();
                        let _ = child.wait();
                        log_line(&run_log, &format!("[desktop] backend pid={pid} stopped"));
                    }
                }
            }
        }
    });
}