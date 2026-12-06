import { useEffect, useState } from "react";
import type { Narration } from "../api";
import { Icon } from "../icons";
import {
  deviceTooSlow,
  deviceVoiceKept,
  deviceVoiceOf,
  loadDeviceVoice,
  removeDeviceVoice,
  setLessonAudioPlace,
  useLessonAudioPlace,
  VOICE_DOWNLOAD_MB,
} from "./device-narrator";
import { prettyVoice } from "./NarratorPicker";

/**
 * Settings › Voice › Lessons: where this device's lesson recordings are made (here, with its own
 * copy of the narrator's voice, or on the server), and the downloaded voice. Per device: a phone
 * may be too slow where the PC isn't.
 */
export function LessonAudioSettings({ narration }: { narration: Narration | null }) {
  const place = useLessonAudioPlace();
  const [kept, setKept] = useState<boolean | null>(null);
  const [download, setDownload] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const slow = deviceTooSlow();
  const narrator = narration?.narrator ?? "";
  const canHere = !!deviceVoiceOf(narrator);
  useEffect(() => {
    void deviceVoiceKept().then(setKept);
  }, [place]);

  const fetchVoice = async () => {
    setErr(null);
    setDownload(0);
    try {
      await loadDeviceVoice(setDownload);
      setKept(true);
    } catch (e) {
      setErr(`The voice didn't download: ${(e as Error).message}`);
    } finally {
      setDownload(null);
    }
  };
  const remove = async () => {
    await removeDeviceVoice();
    setKept(false);
  };

  return (
    <div className="card" data-help-key="settings.lessons">
      <div className="card-head">
        <Icon name="learn" />
        <h3>Lessons</h3>
      </div>
      <p className="muted small">
        A lesson you ask for on this device is recorded here, with this device's own copy of the narrator's voice, and the recording is shared with your other devices. That keeps the server (and its bill) small. Until it is recorded, the live voice reads it.
      </p>
      <fieldset className="stack">
        <legend className="small">Make lesson recordings on</legend>
        <label className="row">
          <input type="radio" name="lesson-audio" checked={place === "device"} onChange={() => setLessonAudioPlace("device")} />
          This device
        </label>
        <label className="row">
          <input type="radio" name="lesson-audio" checked={place === "server"} onChange={() => setLessonAudioPlace("server")} />
          The server (only when you press Record)
        </label>
      </fieldset>
      {place === "device" && !canHere && narration && (
        <p className="small muted">The narrator now is {prettyVoice(narrator)}, which only the server has: lessons are recorded there when you ask. Pick a Kokoro narrator above to record on this device.</p>
      )}
      {place === "device" && slow && (
        <p className="small">
          This device was too slow last time (about {slow.factor}× as long as the lesson), so it doesn't record by itself. Choose <strong>This device</strong> again to give it another go.
        </p>
      )}
      {place === "device" && canHere && (
        <div className="row between wrap small">
          <span>
            Voice on this device:{" "}
            {download !== null ? `downloading, ${Math.round(download * 100)}%` : kept ? "downloaded" : `not downloaded yet (about ${VOICE_DOWNLOAD_MB} MB, once)`}
          </span>
          {download === null &&
            (kept ? (
              <button className="small ghost" onClick={() => void remove()}>
                Remove
              </button>
            ) : (
              <button className="small" onClick={() => void fetchVoice()}>
                Download now
              </button>
            ))}
        </div>
      )}
      {err && <p className="error small">{err}</p>}
    </div>
  );
}
