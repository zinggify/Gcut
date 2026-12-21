mod commands;
mod error;
mod ffmpeg;
mod history;
mod types;

pub fn run() {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
        .try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::detect::detect_video_shots,
            commands::preview::prepare_video_preview,
            commands::export::export_shot_segments,
            commands::export_images::export_shot_images,
            commands::export_images::save_single_frame,
            commands::export_images::delete_captured_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
