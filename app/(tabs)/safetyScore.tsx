import { supabase } from '@/lib/supabase';
import * as Location from 'expo-location';
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, useColorScheme, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';


// Crime definition, does not need as many fields as there are fewer points of interest
type Crime = {
  id: string,
  incident_from_date: string,
  location_latitude: number,
  location_longitude: number,
  severity?: number | null,
  offense_code_lookup?: {
    severity?: number | null;
  } | null;
};

// All of the data will be held and has the information we want to show
type SafetyMetrics = {
  score: number,
  label: string,
  color: string,
  avgSeverity: number,
  avgDistance: number,
  mostRecentCrime: string,
  crimeCount: number,
};

const filter = [0.25]; // Similar to the one in crime list, only 1 value since we decided not to do additional distances
const max_days = 1095; // If crime was within last 3 years, its worth looking into

// Compute severity to scale up to 100
const normalize_severity = (severity?: number | null): number => {
  if (!severity) return 0;
  const result = ((severity - 1) / 4) * 100;
  return result;
};

// Compute distance to scale up to 100
const normalize_distance = (distanceMiles: number, maxNumMiles: number): number => {
  if (distanceMiles >= maxNumMiles) return 0;
  const result = (1 - distanceMiles / maxNumMiles) * 100;
  return result;
};

// Compute how recent a crime is to scale it up to 100
const normalize_recency = (date: string): number => {
  const prev_date = new Date(date);
  const time_elapsed_days = (Date.now() - prev_date.getTime()) / (1000 * 60 * 60 * 24);
  if (time_elapsed_days >= max_days) return 0;
  const result = (Math.exp(-time_elapsed_days / 180) * 100);
  return result
};

//Color based on score, higher is better
const getLabelAndColor = (score: number): { label: string, color: string } => {
  if (score >= 80) return { label: "Safe", color: "#0ed80e" };
  if (score >= 60) return { label: "Low risk", color: "#c6c604" };
  if (score >= 40) return { label: "Medium risk", color: "#FFA500" };
  if (score >= 0) return { label: "High risk", color: "#FF0000" };
  return { label: "Unknown", color: "#848484" }
};

// Haversine formula for earth coords
const getDistanceMiles = (
  latitude1: number, longitude1: number, latitude2: number, longitude2: number
): number => {
  const radius = 3959; // Earth's radius
  const delta_lat_rads = (latitude2 - latitude1) * (Math.PI / 180);
  const delta_long_rads = (longitude2 - longitude1) * (Math.PI / 180);
  const a = (Math.sin(delta_lat_rads / 2) ** 2) + (Math.cos(latitude1 * (Math.PI / 180))) *
    Math.cos(latitude2 * (Math.PI / 180)) * (Math.sin(delta_long_rads / 2) ** 2);
  const result = 2 * Math.atan2(Math.sqrt(a), Math.sqrt((1 - a)));
  return result * radius;
}

// Create all values for metrics backend work
const calcAllMetrics = (crimes: Crime[], userLatitude: number, userLongitude: number, radiusMiles: number): SafetyMetrics => {
  // Add distance miles to the results
  const closeCrimes = crimes.map((c) => ({
    ...c,
    distanceMiles: getDistanceMiles(userLatitude, userLongitude, c.location_latitude, c.location_longitude),
  })).filter((c) => c.distanceMiles <= radiusMiles);

  if (closeCrimes.length == 0) {
    return {
      score: 100,
      label: 'Safe',
      color: '#0ed80e',
      avgSeverity: 0,
      avgDistance: 0,
      mostRecentCrime: 'No crimes found',
      crimeCount: 0,
    };
  };

  // Calculates the score
  const score_calc = closeCrimes.map((c) => {
    const severe = normalize_severity(
      Array.isArray(c.offense_code_lookup)
        ? c.offense_code_lookup[0]?.severity
        : c.offense_code_lookup?.severity ?? c.severity
    );
    const dist = Math.pow((normalize_distance(c.distanceMiles, radiusMiles)), 1.05);
    const amt_time = normalize_recency(c.incident_from_date);
    // 60% severity, 20% dist, 20% recency
    const result = 0.6 * severe + 0.2 * dist + 0.2 * amt_time;
    return result;
  });

  const avg_score = score_calc.reduce((a, b) => a + b, 0) / score_calc.length; // Avg crime score
  const crimeCountFactor = Math.log10(1 + closeCrimes.length) / Math.log10(1000);
  const counter = crimeCountFactor * 3;
  const score = 100 - Math.min(Math.round(avg_score + counter), 100); // Final score calculation, capped score to 100

  const avgSeverity =
    closeCrimes.reduce((sum, c) => {
      const sev = Array.isArray(c.offense_code_lookup) ? c.offense_code_lookup[0]?.severity ?? c.severity ?? 0
          : c.offense_code_lookup?.severity ?? c.severity ?? 0;
      return sum + sev;
    }, 0) / closeCrimes.length;

  const avgDistance =
    closeCrimes.reduce((sum, c) => sum + c.distanceMiles, 0) / closeCrimes.length;

  const mostRecentCrime = closeCrimes.map((c) => new Date(c.incident_from_date))
    .sort((a, b) => b.getTime() - a.getTime())[0]
    .toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });

  const { label, color } = getLabelAndColor(score);
  return {
    score,
    label,
    color,
    avgSeverity: Math.round(avgSeverity * 10) / 10,
    avgDistance: Math.round(avgDistance * 100) / 100,
    mostRecentCrime,
    crimeCount: closeCrimes.length,
  };
};

export default function SafetyScoreScreen() {
  // Align to phone settings
  const insets = useSafeAreaInsets();
  const color_scheme = useColorScheme();
  const dark_mode = color_scheme == "dark";

  const [metrics, setMetrics] = useState<SafetyMetrics | null>(null);
  const [selectedRadius, setSelectedRadius] = useState<number>(0.25);
  const [loading, setLoading] = useState(false);

  const generateScore = async () => {
    setLoading(true);
    setMetrics(null);

    // Get user location
    const { status } = await Location.requestForegroundPermissionsAsync();
    let userLat = 33.778206;
    let userLng = -84.397857;

    if (status === 'granted') {
      const loc = await Location.getCurrentPositionAsync({});
      userLat = loc.coords.latitude;
      userLng = loc.coords.longitude;

      /***
       * These are the tester values for metric 1,
       * Uncomment these lines below and use different
       * longitudes and latitude values
       * of areas around campus
       *
       * Here is a tool to geocode (scroll for map): https://developers.google.com/maps/documentation/geocoding/guides-v3/overview
       *
       */
      //userLat =  33.772594;
      //userLng = -84.393254;
    }

    // Fetch crimes
    const records_at_time = 1000;
    let incidentResult: any[] = [];
    let incident_from = 0;
    let incident_fetcher = true;
    const time_pass = new Date();
    time_pass.setDate(time_pass.getDate() - max_days)

    // Supabase only allows 1000 records at a time
    while (incident_fetcher) {
      const { data, error } = await supabase
        .from('incident_log')
        .select(`id, incident_from_date, location_latitude, location_longitude, offense_code_lookup (severity)`)
        .not('location_latitude', 'is', null)
        .not('location_longitude', 'is', null).range(incident_from, incident_from + records_at_time - 1)
        .gte('incident_from_date', time_pass.toISOString());

      if (error) {
        console.error('Error fetching crimes:', error.message);
        setLoading(false);
        return;
      }

      incidentResult = [...incidentResult, ...(data ?? [])];
      if (!data || data.length < records_at_time) {
        incident_fetcher = false;
      } else {
        incident_from += records_at_time;
      }
    }

    let currentCrimeResult: any[] = [];
    let currFrom = 0;
    let currRunner = true;
    while (currRunner) {
      const { data, error } = await supabase
        .from('current_crime')
        .select(`
          id,
          date_reported,
          location_latitude,
          location_longitude,
          severity
        `)
        .not('location_latitude', 'is', null)
        .not('location_longitude', 'is', null)
        .range(currFrom, currFrom + records_at_time - 1)
        .gte('date_reported', time_pass.toISOString());

      if (error) {
        console.error('Error fetching crimes:', error.message);
        setLoading(false);
        return;
      }

      currentCrimeResult = [...currentCrimeResult, ...(data ?? [])];
      if (!data || data.length < records_at_time) {
        currRunner = false;
      } else {
        currFrom += records_at_time;
      }
    }


    // incident_log rows instantiation
    const incidentRows: Crime[] = incidentResult.map((row: any) => ({
      id: row.id,
      incident_from_date: row.incident_from_date,
      location_latitude: Number(row.location_latitude),
      location_longitude: Number(row.location_longitude),
      offense_code_lookup: Array.isArray(row.offense_code_lookup)
        ? row.offense_code_lookup[0] ?? null
        : row.offense_code_lookup ?? null,
    }));

    // Normalize current_crime rows to same shape
    const currentCrimeRows: Crime[] = currentCrimeResult.map((row: any) => ({
      id: row.id,
      incident_from_date: row.date_reported ?? '',
      location_latitude: Number(row.location_latitude),
      location_longitude: Number(row.location_longitude),
      offense_code_lookup: null,
      severity: row.severity ?? 1,
    }));

    // Merge step
    const allCrimes = [...incidentRows, ...currentCrimeRows]
      .filter((c) => !Number.isNaN(c.location_latitude) && !Number.isNaN(c.location_longitude));

    const result = calcAllMetrics(
      allCrimes ?? [],
      userLat,
      userLng,
      selectedRadius
    );

    setMetrics(result);
    setLoading(false);
  };

  return (
    <View style={[styles.container, dark_mode && styles.containerDark]}>

      {/* Page header */}
      <View style={[
        styles.header,
        dark_mode ? styles.headerDark : styles.headerLight,
        { paddingTop: insets.top + 10 },
      ]}>
        <Text style={[styles.headerText, dark_mode && styles.headerTextDark]}>
          Safety Score
        </Text>
      </View>

      <ScrollView
        contentContainerStyle={[styles.scrollContent, {paddingBottom: insets.bottom + 24},]} showsVerticalScrollIndicator={false}>
        {/* Button triggers score generation, disabled while loading */}
        <TouchableOpacity
          style={[styles.generateButton, loading && styles.generateButtonDisabled]}
          onPress={generateScore}
          disabled={loading}
        >
          {loading ? (<ActivityIndicator color="#fff" />) : (
            <Text style={styles.generateButtonText}>
              Generate Safety Score
            </Text>
          )}
        </TouchableOpacity>

        {/* Score circle and breakdown shown after generation */}
        {metrics && (<>
            {/* Score circle with number, label and color */}
            <View style={styles.scoreSection}>
              <View style={[styles.scoreCircle, { borderColor: metrics.color }]}>
                <Text style={[styles.scoreNumber, { color: metrics.color }]}>
                  {metrics.score}
                </Text>
                <Text style={[styles.scoreOutOf, dark_mode && styles.textMuted]}>
                  /100
                </Text>
                <Text style={[styles.scoreLabel, { color: metrics.color }]}>
                  {metrics.label}
                </Text>
              </View>
            </View>


            <Text style={[styles.sectionLabel, dark_mode && styles.textMuted]}>
              Breakdown
            </Text>

            {/* Metric rows showing the breakdown of the score */}
            <View style={[styles.metricsCard, dark_mode && styles.metricsCardDark]}>
              <MetricRow
                label="Crimes Nearby"
                value={`${metrics.crimeCount}`}
                dark_mode={dark_mode}/>
              <Divider dark_mode={dark_mode} />
              <MetricRow
                label="Avg Severity"
                value={`${metrics.avgSeverity} / 5`}
                dark_mode={dark_mode}/>
              <Divider dark_mode={dark_mode} />
              <MetricRow
                label="Avg Distance"
                value={`${metrics.avgDistance} mi`}
                dark_mode={dark_mode}/>
              <Divider dark_mode={dark_mode} />
              <MetricRow
                label="Most Recent Crime"
                value={metrics.mostRecentCrime}
                dark_mode={dark_mode}/>
              <Divider dark_mode={dark_mode} />
              <MetricRow
                label="Radius Checked"
                value={`${selectedRadius} mi`}
                dark_mode={dark_mode}/>
            </View>
          </>
        )}

        {/* Prompt shown before the user generates a score */}
        {!metrics && !loading && (
          <View style={styles.emptyState}>
            <Text style={[styles.emptyText, dark_mode && styles.textMuted]}>
              Tap the button to generate the safety score in your area
            </Text>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const MetricRow = ({
  label,
  value,
  dark_mode,
}: {
  label: string;
  value: string;
  dark_mode: boolean;
}) => (
  <View style={styles.metricRow}>
    <Text style={[styles.metricLabel, dark_mode && styles.textMuted]}>{label}</Text>
    <Text style={[styles.metricValue, dark_mode && styles.metricValueDark]}>{value}</Text>
  </View>
);

const Divider = ({ dark_mode }: { dark_mode: boolean }) => (
  <View style={[styles.divider, dark_mode && styles.dividerDark]} />
);

//the stylesheet
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5' },
  containerDark: { backgroundColor: '#111' },

  header: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingBottom: 12,
    minHeight: 44,
  },
  headerLight: {
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e5e5e5',
  },
  headerDark: {
    backgroundColor: '#1c1c1e',
    borderBottomWidth: 1,
    borderBottomColor: '#2c2c2e',
  },
  headerText: {
    fontSize: 22,
    fontWeight: 'bold',
    color: '#111',
  },
  headerTextDark: { color: '#fff' },

  scrollContent: {
    padding: 16,
    gap: 12,
  },

  sectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#888',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 4,
  },

  filterContainer: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  filterPill: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 20,
    alignItems: 'center',
    backgroundColor: '#e0e0e0',
  },
  filterPillDark: { backgroundColor: '#2c2c2e' },
  filterPillActive: { backgroundColor: '#ff4444' },
  filterPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#555',
  },
  filterPillTextDark: { color: '#aaa' },
  filterPillTextActive: { color: '#fff' },

  generateButton: {
    backgroundColor: '#ff4444',
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
    marginVertical: 8,
  },
  generateButtonDisabled: {
    backgroundColor: '#ff9999',
  },
  generateButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },

  scoreSection: {
    alignItems: 'center',
    gap: 16,
    paddingVertical: 8,
  },
  scoreCircle: {
    width: 160,
    height: 160,
    borderRadius: 80,
    borderWidth: 6,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.04)',
  },
  scoreNumber: {
    fontSize: 52,
    fontWeight: '800',
    lineHeight: 56,
  },
  scoreOutOf: {
    fontSize: 14,
    color: '#888',
  },
  scoreLabel: {
    fontSize: 15,
    fontWeight: '700',
    marginTop: 4,
  },
  thresholdText: {
    fontSize: 14,
    color: '#555',
    textAlign: 'center',
  },
// metrics stuff
  metricsCard: {
    backgroundColor: '#fff',
    borderRadius: 14,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },

  metricsCardDark: { backgroundColor: '#1c1c1e' },

  metricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },

  metricLabel: {
    fontSize: 15,
    color: '#555',
  },

  metricValue: {
    fontSize: 15,
    fontWeight: '600',
    color: '#111',
  },

  metricValueDark: { color: '#fff' },

  divider: {
    height: 1,
    backgroundColor: '#f0f0f0',
    marginHorizontal: 16,
  },
  dividerDark: { backgroundColor: '#2c2c2e' },

  textMuted: { color: '#aaa' },

  //No score shown yet
  emptyState: {
    alignItems: 'center',
    paddingTop: 48,
    gap: 16,
    paddingHorizontal: 32,
  },
  emptyText: {
    fontSize: 15,
    color: '#888',
    textAlign: 'center',
    lineHeight: 22,
  },
});