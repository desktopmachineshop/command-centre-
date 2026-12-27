# Plan: travel and holidays

Dave asked for a travel and holidays feature in the Personal area with:

1. re-usable lists (packing, before-we-go jobs);
2. important documents (passports, insurance, bookings) to hand;
3. an agent that helps plan trips;
4. a map of each trip's itinerary.

This plan builds on what already exists rather than adding a separate app: `pa` to-dos and
reminders, the calendar tools, `packages/storage` for files, the mail poller for booking emails,
the `research` tools for the agent, cards for chat, and the Personal vertical's org chart (today
"Home & Family" owns trips, with nothing to keep them in).

## The shape of it

One new package, `packages/travel`, the same shape as `pa` and `opengym`:

- Postgres tables (below), a store, and pure helpers with tests beside them;
- an MCP server at `/mcp/travel`, on the Personal vertical only;
- executors for `travel.*` actions, so changes that came from outside input (a booking email)
  wait for Dave like everything else;
- cards: `travel.trip:<id>` and `travel.item:<id>`, so the agent can show a trip or a flight in
  chat with live data;
- a **Travel** page in the PWA: trip list, then per trip the tabs Itinerary, Map, Lists,
  Documents.

### Data

```
trips             id, title, status (idea | planning | booked | travelling | done),
                  start_date, end_date, travellers[] (contact ids), home_base (place),
                  tags[] (beach, city, skiing, abroad, driving, kids…), notes, budget
trip_items        id, trip_id, kind (flight | train | ferry | car | stay | activity | food | note),
                  title, starts_at, ends_at, timezone, from_place, to_place,
                  booking_ref, provider, cost, currency, status (idea | planned | booked),
                  source (dave | agent | email:<message id>), details jsonb
places            id, name, address, lat, lng, provider_id, cached_at   (geocode cache)
list_templates    id, name ("Beach", "Ski", "Weekend city", "Before any trip abroad"), kind (packing | tasks)
template_items    id, template_id, text, section, per_person bool, per_night qty?, when_tags[]
trip_list_items   id, trip_id, text, section, traveller?, qty, packed bool, template_item_id?, removed_at?, removed_reason?
travel_documents  id, kind (passport | licence | insurance | ghic | visa | booking | other),
                  holder (contact id), number_masked, issued, expires, blob_id?, notes
trip_documents    trip_id, document_id   (which documents a trip needs)
```

Times are stored with their own timezone (a 07:10 flight from Bristol lands at 10:40 in Lisbon),
and shown in local time with UK time beside it when they differ.

## 1. Trips and re-usable lists

**Templates** are lists Dave keeps and improves: "Beach", "Ski", "Weekend city break",
"Camping", "Before any trip abroad". Each item can be:

- **per person** ("swimwear") and expanded for each traveller;
- **per night** ("socks ×1 per night, max 7"), sized from the trip's dates;
- **conditional** on the trip's tags ("adapter plug" only when `abroad`, "suncream" only for
  `beach` or `skiing`).

Starting a trip, Dave picks one or more templates (or the agent suggests them from the tags), and
the trip gets its own copy to tick off. Ticking never changes the template. At the end of a trip
the app asks "anything to add to Beach for next time?" so the templates get better: things
forgotten get added, things never used can be dropped.

Two kinds of list, two homes:

- **Packing** lists live in `trip_list_items`: ticked on the phone, often while packing, with no
  dates. Grouped by section (clothes, toiletries, tech, documents) and by person.
- **Jobs** ("book airport parking", "order euros", "check in online", "cat sitter") go onto the
  existing `pa` to-do list as a section `Trips / Lisbon 2027`, with due dates worked out from the
  trip ("check in online" → 24 hours before the outbound flight). They then get reminders, voice,
  the evening wrap and the Today page for free, and don't need a second to-do system.

`pa` tools already cover the jobs. New `travel` tools for the rest: `list_trips`, `get_trip`,
`list_templates`, `apply_template`, `packing_list`, `tick_items`.

## 2. Important documents

What gets kept: passports, driving licences, travel insurance, GHIC cards, visas and travel
authorisations (ETA, ESTA, and ETIAS once it starts), vaccination records, and per-trip booking
confirmations and tickets.

- **Files** go through `packages/storage` (a new `documents` folder, vertical `personal`), so they
  land on Dave's Google Drive under `Command Centre/personal/documents` like other files. A photo
  from the phone, a PDF, or an email attachment ("save this to the Lisbon trip").
- **Metadata** in `travel_documents`: who it belongs to, expiry, and only the last 4 digits of any
  number. The full number is in the file, not in a table or an agent's context.
- **Expiry watch**: a weekly check reminds Dave (via `pa` reminders) well before a document runs
  out, and per trip checks the rules that bite: a passport's validity on the return date (many
  countries want 3 or 6 months left), a GHIC that expires mid-trip, insurance that doesn't cover
  the dates or the destination, an ESTA or ETA still to apply for.
- **On the phone**: the trip's documents and tickets (boarding passes, QR codes) open from the
  trip page and are kept offline by the PWA's service worker for the trip's dates, so they work
  at the gate with no signal. They are removed from the cache once the trip is done.
- **Privacy**: documents are personal data. The `travel` server goes on the Personal area only,
  agents see document metadata (kind, holder, expiry, masked number) but get file contents only
  when a run needs one and Dave asked for it. No action type ever sends a document anywhere
  without approval.

## 3. Maps of the itinerary

A **Map** tab on each trip: every place as a pin, numbered by stop through the whole trip
(`packages/travel/src/stops.ts`) and coloured by day, home as a house, with the route drawn
between them. Flights are drawn as great-circle arcs, trains and drives as lines.
Pick a day to see only that day; tap a pin to open the item. The trip list shows a small static
map for each trip.

Choices (no API keys, no cost for one user):

- **Rendering**: [MapLibre GL JS](https://maplibre.org/) (open source, vector tiles, smooth on
  phones). Leaflet is the lighter alternative but raster-only.
- **Tiles**: [OpenFreeMap](https://openfreemap.org/) (free, no key, no usage limits, OSM data).
  Fallback to a self-hosted PMTiles file on storage if that ever changes.
- **Geocoding**: Nominatim or Photon, called by the server (not the browser), at most one request
  a second, results cached in `places` so each address is looked up once. Agents and booking
  import attach coordinates when they can (a hotel's own address, an airport's IATA code from a
  small bundled airports table) so most items need no lookup at all.
- **Distances and timings**: straight-line distance always; driving and walking time from OSRM's
  public demo server only on demand ("how long from the hotel to the beach?"), cached. Not used
  for anything automatic.

An **export** button gives the trip as GPX/KML and as a Google Maps list of links, for offline
navigation apps.

## 4. Bookings from email

Most of an itinerary arrives by email: flights, hotels, car hire, trains, tickets.

1. **Structured data first**: many airline, hotel and rail confirmations carry schema.org JSON-LD
   (`FlightReservation`, `LodgingReservation`, `TrainReservation`, `RentalCarReservation`,
   `EventReservation`). The mail parser reads it deterministically: no LLM, no guessing.
2. **Agent fallback** for the rest: triage tags the email `travel.booking`, and a cheap agent
   reads it (and any PDF attachment) into trip items.
3. **Matching** to a trip by dates and destination; a booking that fits no trip starts an `idea`
   trip.
4. Booking emails are outside input, so the result is a `travel.add_items` proposal ("Add 3
   bookings to Lisbon 2027"): one tap to approve, with the confirmation saved as a booking
   document. Changes and cancellations ("your flight time has changed") come in the same way as
   `travel.update_item`, and the notification says what moved.

Each booked item can also go onto the calendar (a `calendar.create` proposal, or straight onto a
dedicated "Travel" calendar if Dave sets that policy to auto).

## 5. Agent-assisted planning

A new area in the Personal org chart, **Travel**, reporting to the PA (taking trips off Home &
Family), with a new `trip-planning` skill:

- **From a loose idea to options**: "somewhere warm for a week at half term, under £2,500 for the
  family, no more than 3 hours' flight". The agent uses the brain (the family's preferences, past
  trips and what was liked), `research` to read real pages, and the calendar to check dates are
  free. It returns 2 or 3 costed options, each as an `idea` trip with draft items and a map, so
  Dave compares them in the app rather than in a wall of text.
- **Filling in a booked trip**: day-by-day suggestions around the fixed bookings (opening hours,
  travel time between places, a rest day, rainy-day backups), added as `idea` items Dave keeps or
  drops.
- **Practicalities**: what the destination needs (entry rules, plugs, driving rules, tipping,
  currency), checked against the trip's documents, turned into jobs on the `pa` list.
- **Never books or pays.** Booking stays with Dave: the agent gives links to the provider's own
  page. Prices it quotes are marked with where and when it saw them.
- **Memory**: after a trip, a short note in the brain (`personal/trips/<year>-<place>.md`): where
  we stayed, what was good, what to skip, what to pack next time. That's what makes the next plan
  better.

Autonomy: the agent may create and edit `idea` trips and items itself (internal, like brain
writes). Anything that changes a `booked` item, or comes from outside input, is a proposal.

## 6. On the trip

- **Today page**: a countdown card before departure ("Lisbon in 12 days, 3 jobs left"); during
  the trip a "Today in Lisbon" card with the day's items, the next booking's reference and the
  way to it.
- **Morning brief and evening wrap** pick up the trip: "Flight TP1331 07:10 from Bristol, leave
  by 04:45, online check-in done, boarding passes on the trip page."
- **Flight status** (later, optional): a free-tier flight-status API polled on travel days for
  delays and gate changes, pushed as notifications. Left until the rest is in use.

## Order of work

Each step is useful on its own and ships as its own PR:

1. **Trips and lists** (done): `packages/travel` (tables, store, `travel` MCP tools and `travel.*`
   actions), packing and task templates, jobs on the `pa` list (section `Trips / <title>`), the
   Travel page (`#/travel`: Itinerary, Packing and Jobs tabs, and Templates), a Travel role in the
   Personal org chart with the `trip-planning` skill. Travellers are first names for now, not
   contacts; cards and the post-trip "add to the template?" prompt are still to do (a packing item's
   **Keep** button covers the second by hand). **Generate packing list** on the Packing tab asks the
   agent for the whole list in the trip's chat, and the agent can take items off
   (`remove_packing_items`) or change them (`update_packing_items`). What past trips taught about
   an item is its note (migration `0039_travel_packing_notes`), shown on pointing at it, and
   template items carry theirs onto each trip. How much each traveller needs (2 outfits a day, 2
   warm layers when it's cold, never formula) is a brain note each, `personal/packing/<name>.md`,
   which the agent starts, follows and keeps up to date (the `trip-planning` skill has the layout).
   Each traveller has a list of their own, by the item's `traveller`, which a template's item can
   have too (migration `0040_travel_packing_people`); a name written into the text or the section is
   moved to it on saving (`tagOwner`). The agent's lines are checked (`lineProblem`): more than one
   thing, a personal thing with nobody on it, or a job is refused, saying what to do instead; what
   Dave types himself never is. What's taken off a list is kept with why (migration
   `0041_travel_packing_removed`): the cross offers Undo and a few reasons, nothing puts it back
   unasked ("Too many" does, with a lower number), and a reason that outlasts the trip is written straight into that person's packing rules
   (`apps/server/src/packing-rules-note.ts`), with what's shared in `personal/packing/shared.md`.
2. **Maps** (done): coordinates on itinerary items and a `places` cache (migration
   `0032_travel_places`), Nominatim lookups in the background (paced, cached, destination first:
   "Rossio station, Lisbon"), a Map tab (MapLibre, OpenFreeMap tiles; pins by day, routes, flights
   as great-circle arcs, Pin on map for what wasn't found), GPX and KML export, and the agent tools
   `trip_map` and `find_place`. Then routes: car and bus journeys along roads (OSRM) and trains
   along rail lines (Transitous), with distance and time, worked out in the background (migration
   `0033_travel_routes`); flights drawn as bowed arcs. Not done: the small map on each trip card,
   and walking routes between items.
3. **Documents** (done): on Google Drive, as Dave asked: a central folder for permanent
   documents and a folder per trip, each with its own Google account and folder, set in Travel
   settings (Google's picker for existing folders, or a path the app makes). Documents with expiry,
   issuer and the last 4 of the number; renewal to-dos with reminders (passport 9 months ahead);
   per-trip checks (passport validity incl. the 6-month rule, licence for driving, GHIC, visas,
   insurance); trip files (bookings, tickets) in the trip's folder; agent tools `list_documents`
   and `trip_documents` (no file contents). Migration `0034_travel_documents`. Then, as Dave asked, each trip
   gets its own Drive folder kept up to date: made with the trip, renamed with it, holding a trip
   summary Doc rewritten from the trip whenever it changes (migration `0035_travel_trip_folders`),
   and agents can read any Drive file (drive.readonly, the `drive` tools) and save copies and
   notes in the trip folder (`save_to_trip_folder`, `write_trip_note`). Not done: tickets kept
   offline on the phone for the trip's dates.
4. **Booking import**: JSON-LD parsing in `packages/email`, the agent fallback, `travel.*`
   proposals and calendar entries.
5. **Travel agent**: the org-chart area, the `trip-planning` skill, options as `idea` trips,
   post-trip brain notes. The post-trip part is done: a questionnaire on each trip's Review tab
   (migration `0038_travel_trip_reviews`), written to the trip's brain note and read back by the
   agent with `trip_lessons` before it plans the next trip; `save_trip_review` fills it in from chat.
6. **On-trip extras**: Today cards, brief/wrap changes, then flight status if wanted.

## Questions for Dave

- **Who travels**: the travellers on trips are contacts; which family members (and their
  documents) should be set up first?
- **Documents on Drive**: fine for scans of passports to sit in Google Drive alongside the other
  files, or should travel documents stay on the server's own storage only?
- **Sharing**: is a read-only trip link for family (itinerary, map, their own packing list)
  wanted, or is it just Dave's view?
- **Budget**: track spend against the trip's budget (by hand now, from the bank feed once finance
  in docs/plans/health-and-money.md lands), or leave money out?
