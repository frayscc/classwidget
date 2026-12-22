//! A dedicated local SAPI worker serializes important classroom notices.
use super::{Alert, Campus};
use std::sync::{OnceLock, mpsc};
use windows::{
    Win32::{Media::Speech::*, System::Com::*},
    core::BSTR,
};

pub(super) fn enqueue(campus: &'static Campus, alert: Alert) {
    static QUEUE: OnceLock<mpsc::SyncSender<Alert>> = OnceLock::new();
    let queue = QUEUE.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(100);
        let spawned = std::thread::Builder::new()
            .name("classroom-speech".into())
            .spawn(move || {
                // Each COM interface stays on this thread. No system volume or
                // default voice changes, and no notification text in logs.
                unsafe {
                    if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
                        log::warn!("speech unavailable: COM initialization");
                        return;
                    }
                    for alert in rx {
                        if campus.speech_current(&alert) && play(campus, &alert).is_err() {
                            log::warn!(
                                "speech unavailable: check local Windows voice and audio output"
                            );
                        }
                    }
                    CoUninitialize();
                }
            });
        if spawned.is_err() {
            log::warn!("speech worker unavailable");
        }
        tx
    });
    if queue.try_send(alert).is_err() {
        log::warn!("speech queue unavailable");
    }
}

fn play(campus: &Campus, alert: &Alert) -> windows::core::Result<()> {
    unsafe {
        let voice: ISpeechVoice = CoCreateInstance(&SpVoice, None, CLSCTX_INPROC_SERVER)?;
        if let Ok(voices) = voice.GetVoices(&BSTR::from("Language=804"), &BSTR::new())
            && let Ok(chinese) = voices.Item(0)
        {
            voice.putref_Voice(&chinese)?;
        }
        if !campus.speech_current(alert) {
            return Ok(());
        }
        let text = BSTR::from(format!("{}。{}", alert.title, alert.body).as_str());
        let flags = SpeechVoiceSpeakFlags(SVSFlagsAsync.0 | SVSFIsNotXML.0);
        voice.Speak(&text, flags)?;
        let started = std::time::Instant::now();
        while !voice.WaitUntilDone(200)?.as_bool() {
            if !campus.speech_current(alert) || started.elapsed().as_secs() > 240 {
                voice.Speak(
                    &BSTR::new(),
                    SpeechVoiceSpeakFlags(flags.0 | SVSFPurgeBeforeSpeak.0),
                )?;
                break;
            }
        }
    }
    Ok(())
}
