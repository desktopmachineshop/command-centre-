import { type FormEvent, useEffect, useState } from "react";
import type { Api, ReviewInput, TripReview as Review, TripView } from "../api";

type Verdict = Review["items"][number]["verdict"];
interface Form {
  rating: number | null;
  wentWell: string;
  wentBadly: string;
  /** One thing a line. */
  forgotToPack: string;
  notUsed: string[];
  forgotToOrganise: string;
  pace: Review["pace"];
  items: Record<string, { verdict: Verdict; note: string }>;
  nextTime: string;
}

const RATINGS = [
  [1, "Poor"],
  [2, "Not great"],
  [3, "OK"],
  [4, "Good"],
  [5, "Great"],
] as const;
const PACES = [
  ["too-busy", "Too busy"],
  ["right", "About right"],
  ["too-quiet", "Too quiet"],
] as const;
const VERDICTS = [
  ["again", "Do again"],
  ["fine", "Fine"],
  ["skip", "Skip next time"],
] as const;

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

function formOf(r: Review | null): Form {
  return {
    rating: r?.rating ?? null,
    wentWell: r?.wentWell ?? "",
    wentBadly: r?.wentBadly ?? "",
    forgotToPack: (r?.forgotToPack ?? []).join("\n"),
    notUsed: r?.notUsed ?? [],
    forgotToOrganise: (r?.forgotToOrganise ?? []).join("\n"),
    pace: r?.pace ?? null,
    items: Object.fromEntries((r?.items ?? []).map((i) => [i.itemId, { verdict: i.verdict, note: i.note }])),
    nextTime: r?.nextTime ?? "",
  };
}

/** The answers that differ from what was saved: only those are sent, so an answer the agent added meanwhile stays. */
export function changedAnswers(form: Form, saved: Form): ReviewInput {
  const out: ReviewInput = {};
  const differs = (k: keyof Form) => JSON.stringify(form[k]) !== JSON.stringify(saved[k]);
  if (differs("rating")) out.rating = form.rating;
  if (differs("wentWell")) out.wentWell = form.wentWell;
  if (differs("wentBadly")) out.wentBadly = form.wentBadly;
  if (differs("forgotToPack")) out.forgotToPack = lines(form.forgotToPack);
  if (differs("notUsed")) out.notUsed = form.notUsed;
  if (differs("forgotToOrganise")) out.forgotToOrganise = lines(form.forgotToOrganise);
  if (differs("pace")) out.pace = form.pace;
  if (differs("items")) out.items = Object.entries(form.items).map(([itemId, v]) => ({ itemId, ...v }));
  if (differs("nextTime")) out.nextTime = form.nextTime;
  return out;
}

const UPDATE_LISTS =
  "I've filled in this trip's review. Look at what we forgot, didn't use and didn't organise, and update my packing and task templates to match. Tell me what you added, and list anything you think should come off a template for me to remove.";

/** The questionnaire for after a trip. Its answers go to the brain and to the agent when it plans the next one. */
export function TripReview({ api, view, reload }: { api: Api; view: TripView; reload: () => Promise<unknown> }) {
  const review = view.review ?? null;
  const [saved, setSaved] = useState(() => formOf(review));
  const [form, setForm] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const changes = changedAnswers(form, saved);
  const dirty = Object.keys(changes).length > 0;
  // Saved elsewhere (the agent in the trip's chat, another device): show it, unless something here is unsaved.
  useEffect(() => {
    if (dirty) return;
    const next = formOf(review);
    setSaved(next);
    setForm(next);
  }, [review?.updatedAt]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setDone(null);
    setForm((f) => ({ ...f, [k]: v }));
  };
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    setErr(null);
    setDone(null);
    try {
      setDone(await fn());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const next = formOf(await api.saveTripReview(view.trip.id, changes));
      setSaved(next);
      setForm(next);
      await reload();
      return "Saved. The travel assistant will use this when it plans your next trip.";
    });
  };
  const updateLists = () =>
    void act(async () => {
      await api.tripChat(view.trip.id, UPDATE_LISTS);
      await reload();
      return "Sent to the trip chat: the assistant is updating your templates.";
    });

  const area = (k: "wentWell" | "wentBadly" | "forgotToPack" | "forgotToOrganise" | "nextTime", label: string, placeholder: string, hint?: string) => (
    <label className="field">
      <span>{label}</span>
      <textarea value={form[k]} onChange={(e) => set(k, e.target.value)} rows={3} maxLength={5000} placeholder={placeholder} />
      {hint && <span className="muted small">{hint}</span>}
    </label>
  );
  const packed = [...new Set([...view.packing.map((p) => p.text), ...form.notUsed])];
  // What was only an idea probably didn't happen; anything already answered stays, deleted items included.
  const items = [
    ...view.items.filter((i) => (i.status !== "idea" && i.kind !== "note") || form.items[i.id]).map((i) => ({ id: i.id, title: i.title })),
    ...(review?.items ?? []).filter((r) => !view.items.some((i) => i.id === r.itemId)).map((r) => ({ id: r.itemId, title: r.title })),
  ];
  const verdict = (id: string, v: string) => {
    const { [id]: had, ...rest } = form.items;
    set("items", v ? { ...rest, [id]: { verdict: v as Verdict, note: had?.note ?? "" } } : rest);
  };

  return (
    <form className="card travel-form trip-review" onSubmit={save} data-help-pane="travel.review">
      <p className="muted small">Answer what you like and leave the rest. The travel assistant reads this before it plans your next trip.</p>
      <Choice label="How was it overall?" name="rating" options={RATINGS} value={form.rating} onChange={(v) => set("rating", v)} />
      {area("wentWell", "What went well?", "The hotel was a short walk from everything")}
      {area("wentBadly", "What didn't?", "The transfer was late and we missed dinner")}
      {area("forgotToPack", "What did you forget to pack?", "Travel adapter\nSuncream", "One thing a line.")}
      {packed.length > 0 && (
        <fieldset className="trip-review-choice">
          <legend>What did you pack and not use?</legend>
          <div className="chips">
            {packed.map((text) => {
              const on = form.notUsed.includes(text);
              return (
                <label key={text} className={`chip ${on ? "on" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => set("notUsed", on ? form.notUsed.filter((x) => x !== text) : [...form.notUsed, text])} />
                  {text}
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      {area("forgotToOrganise", "What should you have organised before leaving?", "Airport parking\nZoo tickets", "One thing a line.")}
      <Choice label="How busy were the days?" name="pace" options={PACES} value={form.pace} onChange={(v) => set("pace", v)} />
      {items.length > 0 && (
        <fieldset className="trip-review-choice">
          <legend>Would you do these again?</legend>
          <ul className="list">
            {items.map((i) => {
              const answer = form.items[i.id];
              return (
                <li key={i.id} className="row wrap trip-review-item">
                  <span className="grow">{i.title}</span>
                  <select value={answer?.verdict ?? ""} onChange={(e) => verdict(i.id, e.target.value)} aria-label={`${i.title}: do it again?`}>
                    <option value="">No answer</option>
                    {VERDICTS.map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {answer && (
                    <input
                      value={answer.note}
                      onChange={(e) => set("items", { ...form.items, [i.id]: { ...answer, note: e.target.value } })}
                      maxLength={500}
                      placeholder="Why? (optional)"
                      aria-label={`${i.title}: why?`}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </fieldset>
      )}
      {area("nextTime", "What would you do differently next time?", "Stay a night longer, fly later in the day")}
      {err && <p className="error">{err}</p>}
      {done && (
        <p className="small" role="status">
          {done}
        </p>
      )}
      <div className="row wrap">
        <button type="submit" className="primary" disabled={busy || !dirty}>
          Save
        </button>
        {review && !dirty && (review.forgotToPack.length > 0 || review.notUsed.length > 0 || review.forgotToOrganise.length > 0) && (
          <button type="button" disabled={busy} onClick={updateLists}>
            Update my templates from this
          </button>
        )}
      </div>
    </form>
  );
}

/** One answer from a few, as chips; choosing it again clears it. */
function Choice<T extends string | number>({ label, name, options, value, onChange }: { label: string; name: string; options: readonly (readonly [T, string])[]; value: T | null; onChange: (v: T | null) => void }) {
  return (
    <fieldset className="trip-review-choice">
      <legend>{label}</legend>
      <div className="chips">
        {options.map(([v, text]) => (
          <label key={v} className={`chip ${value === v ? "on" : ""}`}>
            <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} onClick={() => value === v && onChange(null)} />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
