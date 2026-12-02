import { useState } from "react";
import type { Api, ChatFile, TripView } from "../api";
import { Composer } from "../composer";
import { Icon } from "../icons";
import type { LiveFeed } from "../live";
import { ErrorBanner } from "../ui";
import { TaskView } from "./TaskView";

const PLACEHOLDER = "Ask about this trip: plan a free day, add the hotel, what's left to book?";

/**
 * The trip's own chat with the travel agent: one conversation that carries on across visits, so
 * the agent keeps what was said (it resumes its session, and can read the chat back). What it
 * changes shows on the page beside it as it happens.
 */
export function TripChat({ api, feed, view, started }: { api: Api; feed: LiveFeed; view: TripView; started: () => void }) {
  const [justStarted, setJustStarted] = useState<string | null>(null);
  const taskId = justStarted ?? view.chatTaskId ?? null;
  const start = (
    <StartChat
      api={api}
      tripId={view.trip.id}
      again={!!taskId}
      onStarted={(id) => {
        setJustStarted(id);
        started();
      }}
    />
  );
  return (
    <aside className="card trip-chat" aria-label="Trip chat" data-help-pane="travel.chat">
      <h3 className="row trip-chat-head">
        <Icon name="chat" size={18} /> Trip chat
      </h3>
      {taskId ? <TaskView key={taskId} api={api} feed={feed} id={taskId} embedded={{ missing: start, placeholder: PLACEHOLDER }} /> : start}
    </aside>
  );
}

/** The first message of a trip's chat (or the first after its old conversation was cleared away). */
function StartChat({ api, tripId, again, onStarted }: { api: Api; tripId: string; again: boolean; onStarted: (taskId: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (message: string, files: ChatFile[]) => {
    setBusy(true);
    setError(null);
    try {
      const { task } = await api.tripChat(tripId, message, files.map((f) => f.id));
      setText("");
      onStarted(task.id);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="trip-chat-start">
      <p className="muted small">
        {again
          ? "This trip's earlier chat has been cleared away. Start it again: the agent still sees the trip as it is."
          : "Talk to the travel agent about this trip. It's one conversation that carries on whenever you come back, and what it changes shows here as it happens."}
      </p>
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <Composer api={api} value={text} onChange={setText} onSend={send} busy={busy} className="reply-box" label="Message" placeholder={PLACEHOLDER} />
    </div>
  );
}
