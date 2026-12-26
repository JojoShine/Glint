use super::{
    audio::Audio,
    encoder::{Encoder, TICKS},
    *,
};
use image::{
    codecs::gif::{GifEncoder, Repeat},
    Delay, Frame, RgbaImage,
};
use std::{
    fs,
    sync::mpsc,
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub(super) struct Recording {
    stop: mpsc::Sender<()>,
    worker: JoinHandle<Result<String, PlatformError>>,
}

struct Gif {
    frames: mpsc::SyncSender<(u32, RgbaImage)>,
    worker: JoinHandle<Result<(), PlatformError>>,
    next_ms: u32,
}

impl Gif {
    fn new(path: &str) -> Self {
        let file = Path::new(path).with_extension("gif");
        let (frames, rx) = mpsc::sync_channel::<(u32, RgbaImage)>(3);
        let worker = thread::spawn(move || {
            let mut gif = GifEncoder::new_with_speed(
                std::io::BufWriter::new(fs::File::create(file).map_err(failed)?),
                20,
            );
            gif.set_repeat(Repeat::Infinite).map_err(failed)?;
            let mut it = rx.into_iter().peekable();
            while let Some((time, img)) = it.next() {
                let ms = it.peek().map_or(100, |(next, _)| next - time);
                gif.encode_frame(Frame::from_parts(
                    img,
                    0,
                    0,
                    Delay::from_numer_denom_ms(ms, 1),
                ))
                .map_err(failed)?;
            }
            Ok(())
        });
        Self {
            frames,
            worker,
            next_ms: 0,
        }
    }

    fn push(&mut self, frame: &RgbaImage, time: Duration) {
        if time >= Duration::from_secs(15) || time.as_millis() < self.next_ms as u128 {
            return;
        }
        let ms = time.as_millis() as u32;
        self.next_ms = (ms / 100 + 1) * 100;
        let scale = (960. / frame.width().max(frame.height()) as f64).min(1.);
        let thumbnail = image::imageops::thumbnail(
            frame,
            (frame.width() as f64 * scale).round().max(1.) as u32,
            (frame.height() as f64 * scale).round().max(1.) as u32,
        );
        let _ = self.frames.try_send((ms, thumbnail));
    }

    fn finish(self) -> Result<(), PlatformError> {
        drop(self.frames);
        self.worker.join().map_err(|_| failed("GIF 导出线程异常"))?
    }
}

fn record(
    path: String,
    screen: Option<ScreenRecordConfig>,
    system: bool,
    mic: bool,
    ready: mpsc::Sender<()>,
    stop: mpsc::Receiver<()>,
) -> Result<String, PlatformError> {
    let output = Path::new(&path);
    if let Some(dir) = output.parent() {
        fs::create_dir_all(dir).map_err(failed)?;
    }
    let fps = screen.as_ref().map_or(50, |s| s.fps);
    let interval = Duration::from_secs_f64(1. / fps as f64);
    let mut video = None;
    let export_gif = screen.as_ref().is_some_and(|s| s.export_gif);
    if let Some(cfg) = screen {
        let (Some(x), Some(y), Some(width), Some(height)) =
            (cfg.crop_x, cfg.crop_y, cfg.crop_width, cfg.crop_height)
        else {
            return Err(failed("请先框选录屏区域"));
        };
        let monitor = monitor(cfg.display_id)?;
        let first = monitor
            .capture_region(x, y, width, height)
            .map_err(failed)?;
        video = Some((
            monitor,
            CropRectU32 {
                x,
                y,
                width,
                height,
            },
            Some(first),
        ));
    }
    let dimensions = video.as_ref().map(|(_, c, _)| (c.width, c.height, fps));
    let mut encoder = Encoder::new(&path, dimensions, system || mic).map_err(|e| {
        failed(format!(
            "无法初始化 Windows 媒体编码器，请检查媒体功能和录制尺寸。{e}"
        ))
    })?;
    let clock = Instant::now();
    let audio = match Audio::start(system, mic, clock) {
        Ok(audio) => audio,
        Err(err) => {
            drop(encoder);
            let _ = fs::remove_file(output);
            return Err(err);
        }
    };
    let mut gif = export_gif.then(|| Gif::new(&path));
    let result = (|| {
        let mut start = Some(ready);
        loop {
            let time = if start.is_some() {
                Duration::ZERO
            } else {
                clock.elapsed()
            };
            if let Some((monitor, c, first)) = &mut video {
                let img = match first.take() {
                    Some(frame) => frame,
                    None => monitor
                        .capture_region(c.x, c.y, c.width, c.height)
                        .map_err(failed)?,
                };
                encoder.frame(&img, (time.as_nanos() / 100) as i64, TICKS / fps as i64)?;
                if let Some(gif) = &mut gif {
                    gif.push(&img, time);
                }
            }
            if let Some(sender) = start.take() {
                let _ = sender.send(());
            }
            audio.flush(&encoder, time.saturating_sub(Duration::from_millis(80)))?;
            let wait = (time + interval).saturating_sub(clock.elapsed());
            if !matches!(
                stop.recv_timeout(wait),
                Err(mpsc::RecvTimeoutError::Timeout)
            ) {
                break;
            }
        }
        audio.flush(&encoder, clock.elapsed())
    })();
    drop(audio);
    let finalized = encoder.finish();
    let exported = gif.map(Gif::finish).transpose();
    result?;
    finalized?;
    exported.map_err(|e| failed(format!("MP4 已保存，导出 GIF 失败。{e}")))?;
    Ok(path)
}

impl WindowsBackend {
    fn start(
        &self,
        path: String,
        screen: Option<ScreenRecordConfig>,
        system: bool,
        mic: bool,
    ) -> Result<(), PlatformError> {
        let mut active = self.recording.lock().unwrap();
        if active.is_some() {
            return Err(failed("已有录制任务"));
        }
        let (stop, rx) = mpsc::channel();
        let (ready, started) = mpsc::channel();
        let worker = thread::spawn(move || record(path, screen, system, mic, ready, rx));
        if started.recv().is_err() {
            return worker
                .join()
                .map_err(|_| failed("录制线程异常"))?
                .map(|_| ());
        }
        *active = Some(Recording { stop, worker });
        Ok(())
    }

    fn stop(&self) -> Result<String, PlatformError> {
        let task = self
            .recording
            .lock()
            .unwrap()
            .take()
            .ok_or_else(|| failed("没有正在进行的录制"))?;
        let _ = task.stop.send(());
        task.worker.join().map_err(|_| failed("录制线程异常"))?
    }
}

impl MediaBackend for WindowsBackend {
    fn take_recording_error(&self) -> Option<PlatformError> {
        let mut active = self.recording.lock().ok()?;
        if !active.as_ref()?.worker.is_finished() {
            return None;
        }
        match active.take()?.worker.join() {
            Ok(result) => result.err(),
            Err(_) => Some(failed("录制线程异常")),
        }
    }

    fn start_screen_recording(&self, c: &ScreenRecordConfig) -> Result<(), PlatformError> {
        self.start(
            c.output_path.clone(),
            Some(c.clone()),
            c.capture_system_audio,
            c.capture_microphone,
        )
    }
    fn stop_screen_recording(&self) -> Result<String, PlatformError> {
        self.stop()
    }
    fn start_audio_recording(&self, c: &AudioRecordConfig) -> Result<(), PlatformError> {
        self.start(
            c.output_path.clone(),
            None,
            c.capture_system_audio,
            c.capture_microphone,
        )
    }
    fn stop_audio_recording(&self) -> Result<String, PlatformError> {
        self.stop()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recording_rejects_missing_selection_without_creating_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("missing.mp4");
        let backend = WindowsBackend::default();
        let cfg = ScreenRecordConfig {
            display_id: 0,
            crop_x: None,
            crop_y: None,
            crop_width: None,
            crop_height: None,
            fps: 30,
            capture_system_audio: false,
            capture_microphone: false,
            export_gif: true,
            output_path: output.to_string_lossy().into_owned(),
        };
        assert!(backend.start_screen_recording(&cfg).is_err());
        assert!(backend.recording.lock().unwrap().is_none());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn gif_limits_duration_and_preserves_aspect_ratio() {
        use image::AnimationDecoder;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("screen.mp4");
        let mut gif = Gif::new(path.to_str().unwrap());
        let img = RgbaImage::from_pixel(1000, 100, image::Rgba([20, 30, 40, 255]));
        for ms in [0, 50, 100, 15000] {
            gif.push(&img, Duration::from_millis(ms));
        }
        gif.finish().unwrap();
        let file = fs::File::open(path.with_extension("gif")).unwrap();
        let frames = image::codecs::gif::GifDecoder::new(std::io::BufReader::new(file))
            .unwrap()
            .into_frames()
            .collect_frames()
            .unwrap();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].buffer().dimensions(), (960, 96));
    }
}
