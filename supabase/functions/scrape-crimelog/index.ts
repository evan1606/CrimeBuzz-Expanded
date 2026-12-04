import { createClient } from 'supabase';

type CrimeRow = {
  oca_number: string,
  offense_description: string,
  date_reported: string | null,
  time_reported: string | null,
  location: string | null,
  location_latitude: number | null,
  location_longitude: number | null,
  disposition: string | null,
  source_url: string,
  scraped_at: string,
  severity: number,
}

// GT crime log base url and how many results per page
const BASE_URL = 'https://police.gatech.edu/crimelog.php'
const PAGE_SIZE = 100

// GT coords — used to bias geocoding results in case there are other similar street names
const GT_CAMPUS_LAT = 33.7756
const GT_CAMPUS_LNG = -84.3963

// cleans up raw html from a cell into readable text
function cellText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// flips dates to match "YYYY-MM-DD" so supabase date columns are correct
function normalizeDate(value: string): string | null {
  const match = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!match) return null
  const [, month, day, year] = match
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

// Only pull the first HH:MM time out of the occurred cell
function extractTime(occurredText: string): string | null {
  const match = occurredText.match(/(\d{1,2}):(\d{2})/)
  if (!match) return null
  const hours = match[1].padStart(2, '0')
  const minutes = match[2]
  return `${hours}:${minutes}:00`
}

// google geocoding api to turn an address into lat/lng
async function geocodeLocation(
  location: string,
  apiKey: string
): Promise<{ lat: number; lng: number } | null> {
  try {
    const query = `${location}, Georgia Tech, Atlanta, GA`
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&bounds=${GT_CAMPUS_LAT - 0.02},${GT_CAMPUS_LNG - 0.02}|${GT_CAMPUS_LAT + 0.02},${GT_CAMPUS_LNG + 0.02}&key=${apiKey}`

    const response = await fetch(url)
    const data = await response.json()

    if (data.status === 'OK' && data.results?.length > 0) {
      const { lat, lng } = data.results[0].geometry.location
      return { lat, lng }
    }

    // If google can't find it, just log and move on
    console.warn(`Geocoding failed for "${location}": ${data.status}`)
    return null
  } catch (err) {
    console.error(`Geocoding error for "${location}":`, err)
    return null
  }
}

// The actual html parser and GT's crime log uses css grid divs
// not a real <table>, so we match on div.table-row > div
function extractRowsFromHtml(pageHtml: string, sourceUrl: string): Omit<CrimeRow, 'location_latitude' | 'location_longitude'>[] {
  const rows: Omit<CrimeRow, 'location_latitude' | 'location_longitude' | 'severity'>[] = []
  const scrapedAt = new Date().toISOString()

  // get each table/row div block
  const rowRegex = /<div\s+class="table-row">([\s\S]*?)(?=<div\s+class="table-(?:row|header)">|<\/div>\s*<\/div>\s*<\/form>|$)/gi
  let rowMatch: RegExpExecArray | null

  while ((rowMatch = rowRegex.exec(pageHtml)) !== null) {
    const rowContent = rowMatch[1]

    // pull out the 6 child divs (one per column)
    const cells: string[] = []
    const divRegex = /<div>([\s\S]*?)<\/div>/gi
    let divMatch: RegExpExecArray | null

    while ((divMatch = divRegex.exec(rowContent)) !== null) {
      cells.push(cellText(divMatch[1]))
    }

    if (cells.length !== 6) continue

    // cols: offense, case number, date reported, occurred, location, disposition
    const [offense_description, oca_number_raw, date_reported_raw, occurred_raw, location, disposition] = cells

    const oca_number = oca_number_raw.trim()
    if (!/^\d+$/.test(oca_number)) continue

    rows.push({
      oca_number,
      offense_description,
      date_reported: normalizeDate(date_reported_raw),
      time_reported: extractTime(occurred_raw),
      location: location || null,
      disposition: disposition || null,
      source_url: sourceUrl,
      scraped_at: scrapedAt,
    })
  }

  return rows
}

// fetches one page of the crime log and parses it
async function fetchPage(offset: number) {
  const url = offset === 0 ? BASE_URL : `${BASE_URL}?offset=${offset}`

  const response = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 CrimeBuzz Scraper',
      accept: 'text/html,application/xhtml+xml',
    },
  })

  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`)
  }

  const html = await response.text()
  const rows = extractRowsFromHtml(html, url)

  return { url, html, rows }
}

// Returns true if two strings share enough words to be considered a match
const fuzzyMatch = (input: string, candidate: string,
  threshold = 0.67  // 67% of words must match - this is a knob
): boolean => {
  const inputWords = new Set(
    input.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean)
  );
  const candidateWords = candidate
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .split(/\s+/)
    .filter(Boolean);

  if (candidateWords.length === 0) {
    return false;
  }

  const matches = candidateWords.filter((word) => inputWords.has(word)).length;
  const result = (matches / candidateWords.length) >= threshold;
  return result;
};

// Get severity from crime desc lookup
const getSeverityFromLookup = (
  offense: string,
  lookupMap: Map<string, number>
): number | null => {
  const normalizedInput = offense.toLowerCase().trim();


  // Exact match 
  if (lookupMap.has(normalizedInput)) {
    return lookupMap.get(normalizedInput)!;
  }

  // Fuzzy matching
  for (const [label, severity] of lookupMap.entries()) {
    if (fuzzyMatch(normalizedInput, label)) {
      return severity;
    }
  }

  // no luck

  return null; 
};

// Severity based on current data and if new cases follow, it will be mapped, otherwise defaulted to 1
const assignSeverity = (offense: string, lookupMap: Map<string, number>): number => {
  const offense_lower = offense.toLowerCase();
  const lookup = getSeverityFromLookup(offense, lookupMap);

  if (lookup !== null) {
    return lookup;
  }

  // Severity 5 — Very serious
  if (/aggravated assault|aggravated battery|terroristic threat|false imprisonment|convicted felon|firearm|weapon|stalking|sex offender|state sex offender|murder/.test(offense_lower))
    return 5;

  // Severity 4 — Serious
  if (/simple battery|battery|burglary|motor vehicle theft|entering auto|affray|reckless conduct|dc-act in violent|tampering with evidence|simple assault|indecency|public indecency/.test(offense_lower))
    return 4;

  // Severity 3 — Moderate
  if (/theft|larceny|fraud|forgery|identity theft|drugs|drug|dui|carrying weapon|criminal damage|destruction|damage|vandalism|criminal attempt|possession of tools|harassing phone|fraudulent scheme/.test(offense_lower))
    return 3;

  // Severity 2 — Minor
  if (/trespass|loitering|disorderly|possession of alcohol|under 21|marijuana|false identification|giving false information|obstructs|drug equipment|drug related objects|drugs not in original/.test(offense_lower))
    return 2;

  // Severity was unclear/not major enough - We needed a best effort service, but based on current data, the severity mapping will work
  return 1;
};

// main method that runs when the edge function is called
Deno.serve(async () => {
  // clock for metricvs
  const totalStart = performance.now()

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    const googleMapsApiKey = Deno.env.get('GOOGLE_MAPS_API_KEY')

    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY')
    }

    if (!googleMapsApiKey) {
      throw new Error('Missing GOOGLE_MAPS_API_KEY — set it with: npx supabase secrets set GOOGLE_MAPS_API_KEY=your_key')
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey)

    const { data: offenseCodes, error: lookupError } = await supabase
    .from('offense_code_lookup')
    .select('offense_code, crime_label, severity');

    if (lookupError) {
      console.warn('Could not fetch offense_code_lookup:', lookupError.message);
    }

    // Build a map of crime_label (lowercased) to severity for fuzzy matching
    const offenseLookupMap = new Map<string, number>(
      (offenseCodes ?? [])
        .filter((r) => r.crime_label != null && r.severity != null)
        .map((r) => [r.crime_label.toLowerCase().trim(), r.severity])
    );

    // scrape all pages and collect rows
    const allParsedRows: Omit<CrimeRow, 'location_latitude' | 'location_longitude' | 'severity'>[] = []
    const seen = new Set<string>()

    // loop through pages 100 per page, up to 1000
    for (let offset = 0; offset <= 1000; offset += PAGE_SIZE) {
      const { rows } = await fetchPage(offset)

      if (rows.length === 0) break

      for (const row of rows) {
        const key = `${row.oca_number}:::${row.offense_description}`
        if (!seen.has(key)) {
          seen.add(key)
          allParsedRows.push(row)
        }
      }

      if (rows.length < PAGE_SIZE) break
    }

    // mark when scraping finished
    const scrapeMs = Math.round(performance.now() - totalStart)

    const geocodeCache = new Map<string, { lat: number; lng: number } | null>()

    // get all unique location strings
    const uniqueLocations = [...new Set(
      allParsedRows
        .map((r) => r.location)
        .filter((loc): loc is string => loc !== null)
    )]

    const sleeper = (ms : number) => (new Promise((resolve) => setTimeout(resolve, ms)));
    // geocode each unique location
    for (const loc of uniqueLocations) {
      const result = await geocodeLocation(loc, googleMapsApiKey)
      geocodeCache.set(loc, result)
      await sleeper(50); // Delay to ensure no rate limiting
    }

    // mark when geocoding finished
    const geocodeMs = Math.round(performance.now() - totalStart) - scrapeMs

    // map lat/long to each row from the cache
    const allRows: CrimeRow[] = allParsedRows.map((row) => {
      const coords = row.location ? geocodeCache.get(row.location) ?? null : null
      return {
        ...row,
        location_latitude: coords?.lat ?? null,
        location_longitude: coords?.lng ?? null,
        severity: assignSeverity(row.offense_description, offenseLookupMap),
      }
    })

    // insert into supabase — dupes get updated, new rows get inserted
    const { error } = await supabase.from('current_crime').upsert(allRows, {
      onConflict: 'oca_number,offense_description',
    })

    if (error) throw error

    // quick stats for the response
    const geocoded = allRows.filter((r) => r.location_latitude !== null).length
    const failed = allRows.length - geocoded
    const lookupMatches = allRows.filter((r) =>
      getSeverityFromLookup(r.offense_description, offenseLookupMap) !== null
    ).length;

    return new Response(
      JSON.stringify({
        success: true,
        scraped: allRows.length,
        geocoded,
        geocode_failed: failed,
        severity_from_lookup: lookupMatches,
        severity_from_regex: allRows.length - lookupMatches,
        unique_locations: uniqueLocations.length,
        // how long each phase took in ms
        performance: {
          scrape_ms: scrapeMs,
          geocode_ms: geocodeMs,
          total_ms: Math.round(performance.now() - totalStart),
        },
        debug_sample: allRows.slice(0, 3),
      }),
      {
        headers: { 'Content-Type': 'application/json' },
      },
    )
  } catch (error) {
    return new Response(
      JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : String(error),
        failed_after_ms: Math.round(performance.now() - totalStart),
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      },
    )
  }
})