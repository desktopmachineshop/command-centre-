/**
 * Schema for trips, their itineraries and packing lists, and the re-usable list templates.
 * The server applies it as migration `0031_travel` (apps/server/src/db/migrations.ts); the
 * package's own tests apply it to a scratch schema. Never edit it once applied: add a new
 * migration instead.
 */
export const TRAVEL_MIGRATION_ID = "0031_travel";

export const TRAVEL_MIGRATION_SQL = `
  create table trips (
    id uuid primary key,
    title text not null,
    -- idea | planning | booked | travelling | done
    status text not null default 'planning',
    destination text,
    start_date date,
    end_date date,
    -- Names, as Dave calls them ("Dave", "Noah"): per-person packing items are made for each.
    travellers text[] not null default '{}',
    -- What kind of trip: beach, city, skiing, abroad, driving, kids… Templates' items can depend on them.
    tags text[] not null default '{}',
    notes text not null default '',
    -- The trip's section of the personal to-do list (its jobs: "book parking", "check in online").
    jobs_list_id uuid references todo_lists (id) on delete set null,
    created_by text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index trips_dates_idx on trips (start_date);

  create table trip_items (
    id uuid primary key,
    trip_id uuid not null references trips (id) on delete cascade,
    -- flight | train | ferry | bus | car | stay | activity | food | note
    kind text not null,
    title text not null,
    -- Local wall-clock times where it happens ("YYYY-MM-DDTHH:MM") and their zones: a flight
    -- leaves in one zone and lands in another. starts_at/ends_at are the instants, for sorting.
    start_local text,
    start_tz text,
    starts_at timestamptz,
    end_local text,
    end_tz text,
    ends_at timestamptz,
    -- A day with no time ("day 3: the beach"); null when start_local is set.
    day date,
    -- Where it is (a stay, an activity), or where it leaves from (a flight, a drive).
    place text,
    -- Where it arrives, for travel between places.
    to_place text,
    booking_ref text,
    provider text,
    cost numeric(12, 2),
    currency text,
    -- idea | planned | booked
    status text not null default 'planned',
    notes text not null default '',
    -- dave | agent
    created_by text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index trip_items_trip_idx on trip_items (trip_id, starts_at);

  create table list_templates (
    id uuid primary key,
    name text not null,
    -- packing: ticked off on the trip page | tasks: jobs before the trip, onto the to-do list with due dates
    kind text not null,
    position integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create unique index list_templates_name_idx on list_templates (lower(name));

  create table template_items (
    id uuid primary key,
    template_id uuid not null references list_templates (id) on delete cascade,
    text text not null,
    section text not null default '',
    -- One for each traveller.
    per_person boolean not null default false,
    -- A quantity per night of the trip ("socks: 1 a night"), capped at max_qty.
    per_night numeric(6, 2),
    max_qty integer,
    -- Only for trips with at least one of these tags; empty for every trip.
    tags text[] not null default '{}',
    -- tasks templates: due this many days before the trip starts (0: the day itself).
    days_before integer,
    position integer not null,
    created_at timestamptz not null default now()
  );
  create index template_items_template_idx on template_items (template_id, position);

  create table trip_list_items (
    id uuid primary key,
    trip_id uuid not null references trips (id) on delete cascade,
    text text not null,
    section text not null default '',
    traveller text,
    qty integer,
    packed boolean not null default false,
    -- Where it came from, so applying a template twice doesn't add it twice.
    template_id uuid references list_templates (id) on delete set null,
    template_item_id uuid references template_items (id) on delete set null,
    position integer not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index trip_list_items_trip_idx on trip_list_items (trip_id, position);
`;

/**
 * Maps (step 2): coordinates on itinerary items and a cache of geocoded places, so each address
 * is looked up once. `*_geo` records what the coordinates came from: "set" (given by Dave or an
 * agent), "found" (geocoded), "missing" (looked up, not found); null means not looked up yet.
 */
export const TRAVEL_PLACES_MIGRATION_ID = "0032_travel_places";

export const TRAVEL_PLACES_MIGRATION_SQL = `
  alter table trip_items
    add column place_lat double precision,
    add column place_lng double precision,
    add column place_geo text,
    add column to_lat double precision,
    add column to_lng double precision,
    add column to_geo text;

  create table places (
    -- The query as looked up, lower-cased and trimmed.
    query text primary key,
    found boolean not null,
    name text,
    lat double precision,
    lng double precision,
    provider text not null,
    cached_at timestamptz not null default now()
  );
`;

/**
 * Routes (maps): how a car, bus or train journey actually goes, along roads or rail lines.
 * `route_key` is what it was worked out for (mode and both ends), so moving an end re-routes it;
 * `route_state` is found or missing (no route), null before it is worked out.
 */
export const TRAVEL_ROUTES_MIGRATION_ID = "0033_travel_routes";

export const TRAVEL_ROUTES_MIGRATION_SQL = `
  alter table trip_items
    add column route jsonb,
    add column route_key text,
    add column route_state text,
    add column route_km double precision,
    add column route_minutes integer,
    add column route_source text;
`;

/**
 * Documents (step 3): passports, licences, insurance and the like, with their files on Google
 * Drive in the folder Travel settings name; files kept for a trip (bookings, tickets) in the
 * trip's own Drive folder; and the settings themselves.
 */
export const TRAVEL_DOCUMENTS_MIGRATION_ID = "0034_travel_documents";

export const TRAVEL_DOCUMENTS_MIGRATION_SQL = `
  create table travel_settings (
    key text primary key,
    value jsonb not null,
    updated_at timestamptz not null default now()
  );

  create table travel_documents (
    id uuid primary key,
    -- passport | licence | id-card | insurance | ghic | visa | vaccination | other
    kind text not null,
    -- Whose it is, by first name as on trips ("Dave", "Noah").
    holder text not null,
    label text not null default '',
    -- Only the last 4 characters of a number are kept; the full number is in the file.
    number_last4 text,
    -- Issuing country or company.
    issuer text,
    issued date,
    expires date,
    notes text not null default '',
    drive_account text,
    drive_file_id text,
    file_name text,
    mime_type text,
    size integer,
    web_link text,
    -- The renewal to-do (with its reminder) on the personal list.
    reminder_item_id uuid,
    created_by text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create index travel_documents_holder_idx on travel_documents (lower(holder), kind);

  create table trip_files (
    id uuid primary key,
    trip_id uuid not null references trips (id) on delete cascade,
    item_id uuid references trip_items (id) on delete set null,
    name text not null,
    mime_type text not null,
    size integer,
    drive_account text not null,
    drive_file_id text not null,
    web_link text,
    created_by text not null,
    created_at timestamptz not null default now()
  );
  create index trip_files_trip_idx on trip_files (trip_id, created_at);

  -- The trip's own Drive folder, made the first time something is kept for it.
  alter table trips add column drive_account text, add column drive_folder_id text, add column drive_folder_link text;
`;

/**
 * Trip folders kept up to date: the trip's summary Google Doc (and what it was last written
 * from, so it's only rewritten when something changed), the folder's name (renamed with the
 * trip), and what each trip file is (an upload, a copy of another Drive file, or a note).
 */
export const TRAVEL_FOLDERS_MIGRATION_ID = "0035_travel_trip_folders";

export const TRAVEL_FOLDERS_MIGRATION_SQL = `
  alter table trips
    add column drive_folder_name text,
    add column summary_doc_id text,
    add column summary_doc_link text,
    add column summary_hash text,
    add column summary_synced_at timestamptz;
  -- upload (added on the trip page) | copy (of another Drive file) | note (a Google Doc an agent keeps)
  alter table trip_files add column kind text not null default 'upload';
`;

/**
 * Trip folders chosen by Dave: a trip can link any Drive folder its account can see (one a
 * friend shared, say) instead of a made one. `drive_folder_how` says which (linked folders are
 * never renamed); `drive_folder_writable` whether the summary can be written there; `drive_auto`
 * whether the trip gets a folder made by itself: trips from now on do, older ones are set by hand.
 */
export const TRAVEL_FOLDER_LINKS_MIGRATION_ID = "0036_travel_folder_links";

export const TRAVEL_FOLDER_LINKS_MIGRATION_SQL = `
  alter table trips
    add column drive_folder_how text,
    add column drive_folder_writable boolean,
    add column drive_auto boolean not null default false;
  update trips set drive_folder_how = 'created', drive_folder_writable = true where drive_folder_id is not null;
  alter table trips alter column drive_auto set default true;
`;

export const TRAVEL_CHAT_MIGRATION_ID = "0037_travel_trip_chat";

/** Each trip's own chat: the task its conversation with the travel agent lives on. */
export const TRAVEL_CHAT_MIGRATION_SQL = `
  alter table trips add column chat_task_id uuid;
`;

export const TRAVEL_REVIEWS_MIGRATION_ID = "0038_travel_trip_reviews";

/** The questionnaire filled in after a trip: its answers (ReviewAnswers in review.ts), and the brain note they are written to. */
export const TRAVEL_REVIEWS_MIGRATION_SQL = `
  create table trip_reviews (
    trip_id uuid primary key references trips (id) on delete cascade,
    answers jsonb not null default '{}',
    brain_path text,
    created_by text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
`;

export const TRAVEL_PACKING_NOTES_MIGRATION_ID = "0039_travel_packing_notes";

/**
 * What's known about taking a thing before ("Dublin 2026: didn't pack enough"), apart from its
 * name. Until now that went in the name in brackets: "Muslins (we ran short in Dublin)" becomes
 * Muslins with the note "We ran short in Dublin", on packing templates and trips not over yet.
 */
export const TRAVEL_PACKING_NOTES_MIGRATION_SQL = `
  alter table template_items add column note text not null default '';
  alter table trip_list_items add column note text not null default '';

  update template_items i
  set text = m.part[1], note = upper(left(m.part[2], 1)) || substr(m.part[2], 2)
  from (select id, regexp_match(text, '^(.*[^[:space:]])[[:space:]]*[(]([^()]*[^()[:space:]])[[:space:]]*[)]$') as part from template_items) m, list_templates t
  where m.id = i.id and m.part is not null and t.id = i.template_id and t.kind = 'packing';

  update trip_list_items i
  set text = m.part[1], note = upper(left(m.part[2], 1)) || substr(m.part[2], 2)
  from (select id, regexp_match(text, '^(.*[^[:space:]])[[:space:]]*[(]([^()]*[^()[:space:]])[[:space:]]*[)]$') as part from trip_list_items) m, trips t
  where m.id = i.id and m.part is not null and t.id = i.trip_id and t.status <> 'done';
`;

export const TRAVEL_PACKING_PEOPLE_MIGRATION_ID = "0040_travel_packing_people";

/**
 * Whose a template's item is, as a trip's items already had. Without it a dog's template could only
 * say so in the text, so who a thing is for moves out of the text and the section into the tag:
 * "Bourbon: food" under Bourbon becomes Food for Bourbon, "Noah outfits" under Noah Outfits for
 * Noah. On packing templates and trips not over yet; the same as `tagOwner` does from now on.
 */
export const TRAVEL_PACKING_PEOPLE_MIGRATION_SQL = `
  alter table template_items add column traveller text;

  create function pg_temp.without_name(item text, who text) returns text language sql immutable as $$
    select case when rest = '' then item else upper(left(rest, 1)) || substr(rest, 2) end
    from (select case when lower(left(item, length(who) + 1)) in (lower(who) || ':', lower(who) || ' ') then btrim(substr(item, length(who) + 2)) else '' end as rest) r
  $$;

  update template_items i
  set traveller = o.name, text = pg_temp.without_name(i.text, o.name), section = case when lower(btrim(i.section)) = lower(o.name) then '' else i.section end
  from (
    select distinct on (x.id) x.id, n.name
    from template_items x
    join list_templates t on t.id = x.template_id and t.kind = 'packing'
    cross join (select distinct unnest(travellers) as name from trips) n
    where not x.per_person and (lower(btrim(x.section)) = lower(n.name) or lower(left(x.text, length(n.name) + 1)) = lower(n.name) || ':')
    order by x.id, lower(btrim(x.section)) = lower(n.name) desc, n.name
  ) o
  where o.id = i.id;

  update trip_list_items i
  set traveller = o.name, text = pg_temp.without_name(i.text, o.name), section = case when lower(btrim(i.section)) = lower(o.name) then '' else i.section end
  from (
    select distinct on (x.id) x.id, n.name
    from trip_list_items x
    join trips t on t.id = x.trip_id and t.status <> 'done'
    cross join lateral unnest(t.travellers) n (name)
    where case when x.traveller is not null then lower(x.traveller) = lower(n.name)
      else lower(btrim(x.section)) = lower(n.name) or lower(left(x.text, length(n.name) + 1)) = lower(n.name) || ':' end
    order by x.id, lower(btrim(x.section)) = lower(n.name) desc, n.name
  ) o
  where o.id = i.id;

  drop function pg_temp.without_name(text, text);
`;

export const TRAVEL_PACKING_REMOVED_MIGRATION_ID = "0041_travel_packing_removed";

/** What was taken off a packing list stays, out of sight, with why: so it can go back on, and nothing puts it back unasked. */
export const TRAVEL_PACKING_REMOVED_MIGRATION_SQL = `
  alter table trip_list_items
    add column removed_at timestamptz,
    add column removed_by text,
    add column removed_reason text check (removed_reason in ('this_trip', 'never', 'other')),
    -- What Dave typed, for "other".
    add column removed_words text not null default '';
`;
