use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

const BUNDLED_AGENT: &str = include_str!("../resources/agent/input_agent.py");
const LOCAL_APP_PY: &str = include_str!("../resources/local/app.py");
const LOCAL_REQUIREMENTS: &str = include_str!("../resources/local/requirements.txt");
const LOCAL_HOST_HTML: &str = include_str!("../resources/local/templates/host.html");
const LOCAL_PLAYER_HTML: &str = include_str!("../resources/local/templates/player.html");
const LOCAL_HOST_JS: &str = include_str!("../resources/local/static/host.js");
const LOCAL_PLAYER_JS: &str = include_str!("../resources/local/static/player.js");
const LOCAL_STYLES_CSS: &str = include_str!("../resources/local/static/styles.css");
const LOCAL_SOCKET_IO_JS: &str = include_str!("../resources/local/static/socket.io.min.js");

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Default)]
struct ProcessState {
    flask: Option<Child>,
    agent: Option<Child>,
}

#[derive(Serialize)]
struct EnvStatus {
    python: Check,
    vigem: Check,
    vgamepad: Check,
    local_web: Check,
    game_exe: Check,
}

#[derive(Serialize)]
struct Check {
    ok: bool,
    message: String,
}

#[derive(Serialize)]
struct ServiceStatus {
    flask: String,
    agent: String,
    host_url: String,
    player_url: String,
}

fn hidden(cmd: &mut Command) -> &mut Command {
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn run_text(program: &str, args: &[&str], cwd: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let out = hidden(&mut cmd)
        .output()
        .map_err(|e| format!("{program} failed: {e}"))?;
    let mut text = String::new();
    text.push_str(&String::from_utf8_lossy(&out.stdout));
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok(text.trim().to_string())
}

fn kill_port(port: u16) {
    let script = format!(
        "$ids = Get-NetTCPConnection -LocalPort {port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; foreach ($id in $ids) {{ if ($id -and $id -ne $PID) {{ Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }} }}"
    );
    let _ = run_text("powershell", &["-NoProfile", "-Command", &script], None);
}

fn write_bundled_agent() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("bbr_muiltiplayer_tauri").join("agent");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create agent temp folder: {e}"))?;
    let path = dir.join("input_agent.py");
    fs::write(&path, BUNDLED_AGENT).map_err(|e| format!("Could not write bundled input agent: {e}"))?;
    Ok(path)
}

fn write_bundled_local_web() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("bbr_muiltiplayer_tauri").join("local_web");
    let templates = dir.join("templates");
    let static_dir = dir.join("static");
    fs::create_dir_all(&templates).map_err(|e| format!("Could not create templates folder: {e}"))?;
    fs::create_dir_all(&static_dir).map_err(|e| format!("Could not create static folder: {e}"))?;

    let files = [
        (dir.join("app.py"), LOCAL_APP_PY),
        (dir.join("requirements.txt"), LOCAL_REQUIREMENTS),
        (templates.join("host.html"), LOCAL_HOST_HTML),
        (templates.join("player.html"), LOCAL_PLAYER_HTML),
        (static_dir.join("host.js"), LOCAL_HOST_JS),
        (static_dir.join("player.js"), LOCAL_PLAYER_JS),
        (static_dir.join("styles.css"), LOCAL_STYLES_CSS),
        (static_dir.join("socket.io.min.js"), LOCAL_SOCKET_IO_JS),
    ];

    for (path, contents) in files {
        fs::write(path, contents).map_err(|e| format!("Could not write bundled local web file: {e}"))?;
    }

    Ok(dir)
}

fn check_command(program: &str, args: &[&str]) -> Check {
    match run_text(program, args, None) {
        Ok(text) if !text.is_empty() => Check {
            ok: true,
            message: text.lines().next().unwrap_or("OK").to_string(),
        },
        Ok(_) => Check {
            ok: true,
            message: "OK".to_string(),
        },
        Err(e) => Check {
            ok: false,
            message: e,
        },
    }
}

fn py_program() -> String {
    // Prefer the launcher on PATH; fall back to the per-user install location,
    // because a freshly installed Python is not in this process's PATH yet.
    if run_text("py", &["-3", "--version"], None)
        .map(|s| s.contains("Python"))
        .unwrap_or(false)
    {
        return "py".to_string();
    }
    if let Ok(base) = std::env::var("LOCALAPPDATA") {
        let candidate = format!("{base}\\Programs\\Python\\Launcher\\py.exe");
        if Path::new(&candidate).is_file() {
            return candidate;
        }
    }
    "py".to_string()
}

fn is_private_ipv4(ip: &str) -> bool {
    let octets: Vec<u8> = ip.split('.').filter_map(|p| p.parse().ok()).collect();
    if octets.len() != 4 {
        return false;
    }
    match octets[0] {
        10 => true,
        172 => (16..=31).contains(&octets[1]),
        192 => octets[1] == 168,
        _ => false,
    }
}

// Candidates are (ipv4, interface alias) pairs from Windows. Preference:
// Windows Mobile Hotspot subnet, then a wireless adapter, then any private IP.
fn pick_lan_ip(candidates: &[(String, String)]) -> Option<(String, String)> {
    let usable: Vec<&(String, String)> = candidates
        .iter()
        .filter(|(ip, _)| is_private_ipv4(ip))
        .collect();
    if let Some((ip, _)) = usable.iter().find(|(ip, _)| ip.starts_with("192.168.137.")) {
        return Some((ip.clone(), "Windows hotspot".to_string()));
    }
    let is_wifi = |alias: &str| {
        let a = alias.to_lowercase();
        a.contains("wi-fi") || a.contains("wifi") || a.contains("wlan") || a.contains("wireless")
    };
    if let Some((ip, _)) = usable.iter().find(|(_, alias)| is_wifi(alias)) {
        return Some((ip.clone(), "Wi-Fi".to_string()));
    }
    usable.first().map(|(ip, _)| (ip.clone(), "LAN".to_string()))
}

fn build_urls(room: &str, signal: &str, lan_ip: Option<&str>) -> (String, String) {
    match lan_ip {
        Some(ip) => (
            format!("http://127.0.0.1:8080/host/{room}?signal=http://127.0.0.1:8080&lan=1"),
            format!("http://{ip}:8080/play/{room}"),
        ),
        None => (
            format!("http://127.0.0.1:8080/host/{room}?signal={signal}"),
            format!("{signal}/play/{room}"),
        ),
    }
}

#[derive(Serialize, Clone)]
struct LanInfo {
    ip: Option<String>,
    label: String,
}

fn lan_info_impl() -> LanInfo {
    let out = run_text(
        "powershell",
        &[
            "-NoProfile",
            "-Command",
            "Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object { $_.NetAdapter.Status -eq 'Up' } | ForEach-Object { foreach ($a in $_.IPv4Address) { \"$($a.IPAddress)|$($_.InterfaceAlias)\" } }",
        ],
        None,
    )
    .unwrap_or_default();
    let candidates: Vec<(String, String)> = out
        .lines()
        .filter_map(|line| {
            let (ip, alias) = line.trim().split_once('|')?;
            Some((ip.trim().to_string(), alias.trim().to_string()))
        })
        .collect();
    match pick_lan_ip(&candidates) {
        Some((ip, label)) => LanInfo { ip: Some(ip), label },
        None => LanInfo {
            ip: None,
            label: "No network detected".to_string(),
        },
    }
}

#[tauri::command]
async fn lan_info() -> LanInfo {
    lan_info_impl()
}

const FIREWALL_RULE: &str = "BBR Muiltiplayer Host (TCP 8080)";

#[tauri::command]
async fn firewall_status() -> bool {
    let script = format!(
        "if (Get-NetFirewallRule -DisplayName '{FIREWALL_RULE}' -ErrorAction SilentlyContinue) {{ 'YES' }}"
    );
    run_text("powershell", &["-NoProfile", "-Command", &script], None)
        .map(|s| s.contains("YES"))
        .unwrap_or(false)
}

#[tauri::command]
async fn restart_pc() -> Result<String, String> {
    let out = run_text(
        "shutdown",
        &["/r", "/t", "5", "/c", "Restarting to finish driver setup (BBR Muiltiplayer Host)"],
        None,
    )?;
    if out.to_lowercase().contains("error") || out.contains("(1190)") {
        Err(out)
    } else {
        Ok("Restarting in 5 seconds — save your work.".to_string())
    }
}

#[tauri::command]
async fn enable_lan_access() -> Result<String, String> {
    // Elevation happens in a child powershell (UAC prompt); '' escapes quotes
    // inside the single-quoted -Command argument.
    let script = format!(
        "try {{ Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-WindowStyle','Hidden','-Command','New-NetFirewallRule -DisplayName ''{FIREWALL_RULE}'' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8080 | Out-Null' -ErrorAction Stop; 'LAUNCHED' }} catch {{ \"CANCELLED: $($_.Exception.Message)\" }}"
    );
    let out = run_text("powershell", &["-NoProfile", "-Command", &script], None)?;
    if out.contains("LAUNCHED") {
        Ok("Windows will ask for permission â€” click Yes. The LAN tile turns green automatically.".to_string())
    } else {
        Err("Permission was declined â€” click Enable again and choose Yes so players can connect.".to_string())
    }
}

fn local_port_open(port: u16) -> bool {
    let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn tcp_reachable(host: &str, port: u16) -> bool {
    let addrs = match (host, port).to_socket_addrs() {
        Ok(addrs) => addrs,
        Err(_) => return false,
    };
    for addr in addrs {
        if TcpStream::connect_timeout(&addr, Duration::from_secs(3)).is_ok() {
            return true;
        }
    }
    false
}

#[derive(Serialize)]
struct LiveStatus {
    flask: bool,
    agent: bool,
}

#[tauri::command]
async fn service_status() -> LiveStatus {
    LiveStatus {
        flask: local_port_open(8080),
        agent: local_port_open(28999),
    }
}

#[tauri::command]
async fn install_python() -> Result<String, String> {
    let script = "$u='https://www.python.org/ftp/python/3.14.3/python-3.14.3-amd64.exe'; $d=Join-Path $env:TEMP 'python_setup.exe'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri $u -OutFile $d; Start-Process -FilePath $d; 'LAUNCHED'";
    let out = run_text("powershell", &["-NoProfile", "-Command", script], None)?;
    if out.contains("LAUNCHED") {
        Ok("Python installer launched â€” click 'Install Now' and keep the defaults. The check turns green automatically.".to_string())
    } else {
        Err(format!("Could not download/launch the Python installer: {out}"))
    }
}

#[tauri::command]
async fn install_vigembus() -> Result<String, String> {
    let script = "$u='https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe'; $d=Join-Path $env:TEMP 'ViGEmBus_Setup.exe'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Uri $u -OutFile $d; Start-Process -FilePath $d; 'LAUNCHED'";
    let out = run_text("powershell", &["-NoProfile", "-Command", script], None)?;
    if out.contains("LAUNCHED") {
        Ok("ViGEmBus installer launched â€” finish its wizard (accept the driver prompt), the check turns green automatically.".to_string())
    } else {
        Err(format!("Could not download/launch the ViGEmBus installer: {out}"))
    }
}

#[tauri::command]
async fn install_vgamepad() -> Result<String, String> {
    // Deliberately NOT hidden: a visible console shows pip progress, and any
    // elevation prompt from the bundled driver setup stays clickable.
    let pyp = py_program();
    let script_path = std::env::temp_dir().join("bbr_install_vgamepad.cmd");
    let script = format!(
        "@echo off\r\n\"{pyp}\" -3 -m pip install vgamepad\r\necho.\r\necho Done - you can close this window.\r\npause\r\n"
    );
    fs::write(&script_path, script).map_err(|e| format!("Could not write install script: {e}"))?;
    let mut cmd = Command::new("cmd");
    cmd.args([
        "/C",
        "start",
        "vgamepad install",
        &script_path.to_string_lossy(),
    ]);
    cmd.stdin(Stdio::null());
    cmd.spawn().map_err(|e| format!("Could not start pip: {e}"))?;
    Ok("Installing vgamepad in a console window â€” the check turns green automatically when it finishes.".to_string())
}

#[tauri::command]
async fn game_status() -> bool {
    run_text(
        "tasklist",
        &["/FI", "IMAGENAME eq PurpleWindowsStore.exe", "/NH"],
        None,
    )
    .map(|s| s.to_lowercase().contains("purplewindowsstore"))
    .unwrap_or(false)
}

#[derive(Serialize)]
struct Connectivity {
    internet: bool,
    signal: bool,
}

#[tauri::command]
async fn connectivity(signal_url: String) -> Connectivity {
    let internet = tcp_reachable("1.1.1.1", 443);
    let trimmed = signal_url.trim();
    let is_https = trimmed.starts_with("https://");
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    let hostport = rest.split('/').next().unwrap_or("");
    let default_port: u16 = if is_https { 443 } else { 80 };
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().unwrap_or(default_port)),
        None => (hostport, default_port),
    };
    let signal = !host.is_empty() && tcp_reachable(host, port);
    Connectivity { internet, signal }
}

#[tauri::command]
async fn check_environment(game_exe: String) -> EnvStatus {
    let pyp = py_program();
    let python = check_command(&pyp, &["-3", "--version"]);

    let local_web = Check {
        ok: true,
        message: "Bundled inside Tauri app".to_string(),
    };

    let game_path = Path::new(&game_exe);
    let game_exe_check = Check {
        ok: game_path.is_file(),
        message: if game_path.is_file() {
            game_exe.clone()
        } else {
            "PurpleWindowsStore.exe not found at this path".to_string()
        },
    };

    let vgamepad_text = run_text(
        &pyp,
        &[
            "-3",
            "-c",
            // The success marker is concatenated at runtime: Python tracebacks
            // echo this source line, so a literal marker would appear in the
            // FAILURE output too and fool the contains() check below.
            "import vgamepad as vg; p=vg.VX360Gamepad(); p.update(); print('VGAMEPAD_' + 'READY')",
        ],
        None,
    );
    let vgamepad = match vgamepad_text {
        Ok(text) if text.contains("VGAMEPAD_READY") => Check {
            ok: true,
            message: "vgamepad OK".to_string(),
        },
        // Turn Python tracebacks into a message a player can act on.
        Ok(text) => {
            let message = if text.contains("VIGEM_ERROR_BUS_NOT_FOUND") {
                "Virtual gamepad bus not reachable — reinstall ViGEmBus or reboot this PC".to_string()
            } else if text.contains("No module named") {
                "vgamepad is not installed yet".to_string()
            } else {
                text.lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("vgamepad check failed")
                    .trim()
                    .to_string()
            };
            Check { ok: false, message }
        }
        Err(e) => Check {
            ok: false,
            message: e,
        },
    };

    // Check the actual bus DEVICE and that a driver is BOUND to it. A
    // half-removed install can leave the service "Running" with no device,
    // and a blocked install can leave a device with no driver (Status still
    // reads OK) — vgamepad fails with VIGEM_ERROR_BUS_NOT_FOUND either way.
    // Matches both hardware ids: Root\ViGEmBus (<=1.17) and
    // Nefarius\ViGEmBus\Gen1 (1.22+); FriendlyName can be empty.
    let vigem_text = run_text(
        "powershell",
        &[
            "-NoProfile",
            "-Command",
            "$d = Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -like 'Nefarius\\ViGEmBus*' -or $_.HardwareID -like 'Root\\ViGEmBus*' -or $_.FriendlyName -like '*Virtual Gamepad Emulation Bus*' } | Select-Object -First 1; if ($d) { $v = (Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName DEVPKEY_Device_DriverVersion -ErrorAction SilentlyContinue).Data; if ($d.Status -eq 'OK' -and $v) { 'BUS_OK' } else { 'BUS_BROKEN' } }",
        ],
        None,
    );
    let vigem = match vigem_text {
        Ok(text) if text.contains("BUS_OK") => Check {
            ok: true,
            message: "ViGEmBus running".to_string(),
        },
        Ok(text) if text.contains("BUS_BROKEN") => Check {
            ok: false,
            message: "ViGEmBus needs repair — install again or restart this PC".to_string(),
        },
        Ok(_) => Check {
            ok: false,
            message: "ViGEmBus driver not found".to_string(),
        },
        Err(e) => Check {
            ok: false,
            message: e,
        },
    };

    EnvStatus {
        python,
        vigem,
        vgamepad,
        local_web,
        game_exe: game_exe_check,
    }
}

#[tauri::command]
fn start_services(
    state: tauri::State<'_, Mutex<ProcessState>>,
    signal_url: String,
    room: String,
    mode: String,
) -> Result<ServiceStatus, String> {
    let clean_room = room.trim().to_uppercase();
    if clean_room.is_empty() {
        return Err("Room code is required.".to_string());
    }

    let local_mode = mode.trim().eq_ignore_ascii_case("local");

    let signal = signal_url.trim().trim_end_matches('/').to_string();
    if !local_mode && signal.is_empty() {
        return Err("Signal URL is required.".to_string());
    }

    let lan_ip: Option<String> = if local_mode {
        match lan_info_impl().ip {
            Some(ip) => Some(ip),
            None => {
                return Err(
                    "No Wi-Fi or hotspot network detected. Connect this PC to a Wi-Fi or hotspot first."
                        .to_string(),
                )
            }
        }
    } else {
        None
    };

    // What players use to reach the server; Flask also prints it into invite links.
    let public_url = match &lan_ip {
        Some(ip) => format!("http://{ip}:8080"),
        None => signal.clone(),
    };
    // Where the host page and input agent reach signaling; local play stays on loopback.
    let signal_for_host = if local_mode {
        "http://127.0.0.1:8080".to_string()
    } else {
        signal.clone()
    };

    let mut guard = state.lock().map_err(|_| "Process state lock failed")?;
    if let Some(mut child) = guard.agent.take() {
        let _ = child.kill();
    }
    kill_port(28999);

    let local_web_dir = write_bundled_local_web()?;
    let local_web_dir_text = local_web_dir.to_string_lossy().to_string();

    let pyp = py_program();
    // Always restart Flask so PUBLIC_URL / LAN_MODE match the selected mode.
    if let Some(mut child) = guard.flask.take() {
        let _ = child.kill();
    }
    kill_port(8080);
    let flask_msg = {
        let mut cmd = Command::new(&pyp);
        cmd.args(["-3", "app.py"])
            .current_dir(&local_web_dir_text)
            .env("PORT", "8080")
            .env("PUBLIC_URL", &public_url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if local_mode {
            cmd.env("LAN_MODE", "1");
        }
        let child = hidden(&mut cmd)
            .spawn()
            .map_err(|e| format!("Could not start Flask app: {e}"))?;
        guard.flask = Some(child);
        if local_mode {
            format!("Flask started on 8080 (LAN mode, public {public_url})")
        } else {
            "Flask started on 8080".to_string()
        }
    };

    let agent_path = write_bundled_agent()?;
    let agent_path_text = agent_path.to_string_lossy().to_string();
    let agent_cwd = agent_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::env::temp_dir());

    let mut agent_cmd = Command::new(&pyp);
    agent_cmd
        .args([
            "-3",
            &agent_path_text,
            "--mode",
            "gamepad",
            "--signal",
            &signal_for_host,
            "--room",
            &clean_room,
        ])
        .current_dir(agent_cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let agent = hidden(&mut agent_cmd)
        .spawn()
        .map_err(|e| format!("Could not start gamepad input agent: {e}"))?;
    guard.agent = Some(agent);

    let (host_url, player_url) = build_urls(&clean_room, &signal_for_host, lan_ip.as_deref());

    Ok(ServiceStatus {
        flask: flask_msg,
        agent: "Gamepad input agent started on 28999".to_string(),
        host_url,
        player_url,
    })
}

#[tauri::command]
fn stop_services(state: tauri::State<'_, Mutex<ProcessState>>) -> Result<String, String> {
    let mut guard = state.lock().map_err(|_| "Process state lock failed")?;
    if let Some(mut child) = guard.agent.take() {
        let _ = child.kill();
    }
    if let Some(mut child) = guard.flask.take() {
        let _ = child.kill();
    }
    kill_port(28999);
    // Flask may be untracked after an app restart; free its port too.
    kill_port(8080);
    Ok("Stopped services.".to_string())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    // cmd `start` splits URLs at `&`, dropping query params â€” use the opener
    // plugin, which passes the full URL to the default browser.
    tauri_plugin_opener::open_url(&url, None::<&str>)
        .map_err(|e| format!("Could not open URL: {e}"))
}

#[tauri::command]
fn launch_game(game_exe: String) -> Result<String, String> {
    let path = Path::new(&game_exe);
    if !path.is_file() {
        return Err("Game exe not found.".to_string());
    }

    // The game is a registered AppX package. Spawning the exe directly creates a
    // 4MB stub with no package identity and no window, so activate it through
    // the shell instead when a package is registered.
    let family = run_text(
        "powershell",
        &[
            "-NoProfile",
            "-Command",
            "(Get-AppxPackage VectorUnit.BeachBuggyRacing).PackageFamilyName",
        ],
        None,
    )
    .unwrap_or_default();
    let family = family.lines().next().unwrap_or("").trim().to_string();
    if !family.is_empty() && !family.contains(' ') {
        let mut cmd = Command::new("explorer.exe");
        cmd.arg(format!("shell:AppsFolder\\{family}!App"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hidden(&mut cmd)
            .spawn()
            .map_err(|e| format!("Could not launch game: {e}"))?;
        return Ok("Game launched.".to_string());
    }

    let mut cmd = Command::new(path);
    if let Some(parent) = path.parent() {
        cmd.current_dir(parent);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hidden(&mut cmd)
        .spawn()
        .map_err(|e| format!("Could not launch game: {e}"))?;
    Ok("Game launched.".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Mutex::new(ProcessState::default()))
        .invoke_handler(tauri::generate_handler![
            check_environment,
            start_services,
            stop_services,
            open_url,
            launch_game,
            service_status,
            connectivity,
            game_status,
            install_python,
            install_vigembus,
            install_vgamepad,
            lan_info,
            firewall_status,
            enable_lan_access,
            restart_pc
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(ip: &str, alias: &str) -> (String, String) {
        (ip.to_string(), alias.to_string())
    }

    #[test]
    fn private_ranges() {
        assert!(is_private_ipv4("192.168.1.5"));
        assert!(is_private_ipv4("10.0.0.2"));
        assert!(is_private_ipv4("172.16.0.1"));
        assert!(is_private_ipv4("172.31.255.1"));
        assert!(!is_private_ipv4("172.32.0.1"));
        assert!(!is_private_ipv4("8.8.8.8"));
        assert!(!is_private_ipv4("169.254.10.1"));
        assert!(!is_private_ipv4("127.0.0.1"));
        assert!(!is_private_ipv4("not-an-ip"));
    }

    #[test]
    fn hotspot_wins_over_wifi() {
        let picked = pick_lan_ip(&[
            c("192.168.1.20", "Wi-Fi"),
            c("192.168.137.1", "Local Area Connection* 12"),
        ])
        .unwrap();
        assert_eq!(picked, ("192.168.137.1".to_string(), "Windows hotspot".to_string()));
    }

    #[test]
    fn wifi_wins_over_ethernet() {
        let picked = pick_lan_ip(&[
            c("192.168.1.10", "Ethernet"),
            c("192.168.1.20", "Wi-Fi"),
        ])
        .unwrap();
        assert_eq!(picked, ("192.168.1.20".to_string(), "Wi-Fi".to_string()));
    }

    #[test]
    fn wlan_alias_counts_as_wifi() {
        let picked = pick_lan_ip(&[c("10.42.0.7", "WLAN")]).unwrap();
        assert_eq!(picked.1, "Wi-Fi");
    }

    #[test]
    fn ethernet_fallback_labelled_lan() {
        let picked = pick_lan_ip(&[c("10.1.2.3", "Ethernet 2")]).unwrap();
        assert_eq!(picked, ("10.1.2.3".to_string(), "LAN".to_string()));
    }

    #[test]
    fn no_usable_ip() {
        assert!(pick_lan_ip(&[c("169.254.1.1", "Ethernet"), c("127.0.0.1", "Loopback")]).is_none());
        assert!(pick_lan_ip(&[]).is_none());
    }

    #[test]
    fn urls_online() {
        let (host, player) = build_urls("BBR001", "https://2play.someless.top", None);
        assert_eq!(host, "http://127.0.0.1:8080/host/BBR001?signal=https://2play.someless.top");
        assert_eq!(player, "https://2play.someless.top/play/BBR001");
    }

    #[test]
    fn urls_local() {
        let (host, player) = build_urls("BBR001", "", Some("192.168.137.1"));
        assert_eq!(host, "http://127.0.0.1:8080/host/BBR001?signal=http://127.0.0.1:8080&lan=1");
        assert_eq!(player, "http://192.168.137.1:8080/play/BBR001");
    }
}
