//The imports
import { supabase } from '@/lib/supabase';
import * as Location from 'expo-location';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View, useColorScheme } from 'react-native';
import MapView, { Heatmap, Marker, PROVIDER_GOOGLE, Region } from 'react-native-maps';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

// Campus location stored
const CAMPUS_REGION: Region = {
  latitude: 33.77820647659115,
  longitude: -84.39785651592538,
  latitudeDelta: 0.05,
  longitudeDelta: 0.05,
};

//Heat map pt criteria
type HeatmapPoint = {
  latitude: number;
  longitude: number;
  weight?: number;
};

// Marker pin grouped by oca_number (one pin, multiple offenses for the same case)
type CrimeMarker = {
  key: string;
  oca_number: string | null;
  latitude: number;
  longitude: number;
  location: string | null;
  date_reported: string | null;
  time_reported: string | null;
  maxSeverity: number;
  offenses: {
    id: string;
    description: string | null;
    disposition: string | null;
    severity: number;
  }[];
};

type ViewMode = 'heatmap' | 'markers';

// User zooms in, helps the small dot issue
const getRadius = (latitudeDelta: number): number => {
  if (latitudeDelta < 0.002) return 170;
  if (latitudeDelta < 0.005) return 140;
  if (latitudeDelta < 0.01) return 105;
  if (latitudeDelta < 0.02) return 80;
  if (latitudeDelta < 0.05) return 60;
  if (latitudeDelta < 0.1) return 40;
  return 30;
};

// 1-5 severity in db mapped to 1-10 for more clearer results
const getSeverityWeight = (severity: number): number => {
  switch (severity) {
    case 1:
      return 2;
    case 2:
      return 4;
    case 3:
      return 8;
    case 4:
      return 16;
    case 5:
      return 24;
    default:
      return 1;
  }
};

// Marker pin color matches heatmap gradient (green -> red by severity)
const getSeverityColor = (severity: number): string => {
  switch (severity) {
    case 1: return '#22c55e';
    case 2: return '#eab308';
    case 3: return '#f97316';
    case 4: return '#ef4444';
    case 5: return '#b91c1c';
    default: return '#6b7280';
  }
};

// "2026-04-16" + "06:40:00" -> "Apr 16, 2026 at 6:40 AM"
const formatDateTime = (date: string | null, time: string | null): string => {
  if (!date) return 'Unknown date';
  try {
    const iso = time ? `${date}T${time}` : date;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return date;
    const dateStr = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    if (!time) return dateStr;
    const timeStr = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return `${dateStr} at ${timeStr}`;
  } catch {
    return date;
  }
};

// Map screen portion
const MapScreen = () => {
  /***
   * region = curr map center and zoom
   * heatmappts = aggregated cells to render
   * Loading = map loading part
   * heat radius = based zoom level, radius of points
   */
  const [region, setRegion] = useState<Region>(CAMPUS_REGION);
  const [heatmapPts, setHeatMapPts] = useState<HeatmapPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [heatRadius, setHeatRadius] = useState<number>(
    getRadius(CAMPUS_REGION.latitudeDelta)
  );

  // Marker view state
  const [markers, setMarkers] = useState<CrimeMarker[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>('heatmap');
  const [selectedMarker, setSelectedMarker] = useState<CrimeMarker | null>(null);

  //Device adaptations
  const insets = useSafeAreaInsets();
  const color_scheme = useColorScheme();
  const dark_mode = color_scheme == "dark";

  // Fetch crimes
  const getAllCrimes = async () => {
    setLoading(true);
    const fetch_start = performance.now()
    const records_at_time = 1000;
    let incidentResult: any[] = [];
    let incident_from = 0;
    let incident_fetcher = true;
    while (incident_fetcher) {
    const { data, error } = await supabase
      .from('incident_log')
      .select(
        'id, location_latitude, location_longitude, offense_code_lookup(severity)'
      )
      .not('location_latitude', 'is', null)
      .not('location_longitude', 'is', null).range(incident_from, incident_from + records_at_time - 1);

    if (error) {
      console.error('Error generating heatmap:', error.message);
      setLoading(false);
      return;
    }

    incidentResult = [...incidentResult, ...(data ?? [])];
    if (!data || data.length < records_at_time) {
      incident_fetcher = false;
    } else {
      incident_from += 1000
    }
  }

    // Shape handling
    const rawPoints: HeatmapPoint[] = incidentResult
      .map((row: any) => {
        let severity = 1;

        if (row.offense_code_lookup) {
          if (Array.isArray(row.offense_code_lookup)) {
            severity = row.offense_code_lookup[0]?.severity ?? 1;
          } else {
            severity = row.offense_code_lookup.severity ?? 1;
          }
        }

        return {
          latitude: Number(row.location_latitude),
          longitude: Number(row.location_longitude),
          weight: getSeverityWeight(Number(severity)),
        };
      })
    const aggregatedPoints = rawPoints.filter(p => (p.weight ?? 0) >= 2);

    setHeatMapPts(aggregatedPoints);
    setLoading(false);
  };

  // Fetch current crimes for marker view — groups rows by oca_number
  // so one case with multiple offenses = one pin w/ all offenses in popup
  const getCurrentCrimes = async () => {
    const { data, error } = await supabase
      .from('current_crime')
      .select('id, oca_number, offense_description, date_reported, time_reported, location, location_latitude, location_longitude, disposition, severity')
      .not('location_latitude', 'is', null)
      .not('location_longitude', 'is', null);

    if (error) {
      console.error('Error loading current crimes:', error.message);
      return;
    }

    const byCase = new Map<string, CrimeMarker>();
    for (const row of (data ?? []) as any[]) {
      const severity = Number(row.severity ?? 1);
      const groupKey = row.oca_number ?? `solo_${row.id}`;
      const existing = byCase.get(groupKey);

      if (existing) {
        existing.offenses.push({
          id: row.id,
          description: row.offense_description ?? null,
          disposition: row.disposition ?? null,
          severity,
        });
        if (severity > existing.maxSeverity) existing.maxSeverity = severity;
      } else {
        byCase.set(groupKey, {
          key: groupKey,
          oca_number: row.oca_number ?? null,
          latitude: Number(row.location_latitude),
          longitude: Number(row.location_longitude),
          location: row.location ?? null,
          date_reported: row.date_reported ?? null,
          time_reported: row.time_reported ?? null,
          maxSeverity: severity,
          offenses: [{
            id: row.id,
            description: row.offense_description ?? null,
            disposition: row.disposition ?? null,
            severity,
          }],
        });
      }
    }

    setMarkers(Array.from(byCase.values()));
  };

  useEffect(() => {
    const init = async () => {
      const [_, __, location] = await Promise.all([
        getAllCrimes(),
        getCurrentCrimes(),
        Location.requestForegroundPermissionsAsync().then(
          async ({ status }) => {
            if (status !== 'granted') return null;
            return Location.getCurrentPositionAsync({});
          }
        ),
      ]);

      if (location) {
        const nextRegion: Region = {
          latitude: location.coords.latitude,
          longitude: location.coords.longitude,
          latitudeDelta: 0.05,
          longitudeDelta: 0.05,
        };

        setRegion(nextRegion);
        setHeatRadius(getRadius(nextRegion.latitudeDelta));
      }
    };

    init();
  }, []);

  // Memoize markers so they don't rebuild on every region change
  const markerElements = useMemo(() => {
    if (viewMode !== 'markers') return null;
    return markers.map((m) => (
      <Marker
        key={m.key}
        coordinate={{ latitude: m.latitude, longitude: m.longitude }}
        pinColor={getSeverityColor(m.maxSeverity)}
        onPress={(e) => {
          e.stopPropagation?.();
          setSelectedMarker(m);
        }}
      />
    ));
  }, [markers, viewMode]);

  // What to return
  return (
    <SafeAreaProvider>
    <View style={[styles.container, dark_mode && styles.containerDark]}>
      {/* Title changes depending on the mode */}
      <View style={[
        styles.header,
        dark_mode ? styles.headerDark : styles.headerLight,
        {paddingTop: insets.top + 10},
      ]}>
        <Text style={[styles.header_text, dark_mode && styles.header_textDark]}>
          {viewMode == 'heatmap' ? 'Historical Crime Data' : 'Current Crime Data'}
        </Text>
      </View>

      {/* Spinner while data loads, map once ready */}
      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={dark_mode ? '#fff':'#555'} />
          <Text style={[styles.loadingText, dark_mode && styles.loadingTextDark]}>Calculating Heatmap...</Text>
        </View>
      ) : (
        <View style={styles.mapWrapper}>
        <MapView
          style={styles.map}
          provider={PROVIDER_GOOGLE}
          region={region}
          showsUserLocation
          onRegionChangeComplete={(nextRegion) => {
            setRegion(nextRegion);
            setHeatRadius(getRadius(nextRegion.latitudeDelta));
          }}
        >
          {/* Heatmap only shown in heatmap mode and the settings used*/}
          {viewMode === 'heatmap' && heatmapPts.length > 0 && (
            <Heatmap
              points={heatmapPts}
              radius={heatRadius}
              opacity={0.95}
              gradient={{
                colors: ['#16df00', '#ffea00', '#ff8000', '#ff0000'],
                startPoints: [0.01, 0.05, 0.1, 0.2],
                colorMapSize: 256,
              }}
            />
          )}
          {/* Pins only shown in marker mode */}
          {markerElements}
        </MapView>

        {/* Floating toggle button — bottom right */}
        <View style={[styles.toggleContainer, { bottom: insets.bottom + 20 }]}>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setViewMode((p) => (p === 'heatmap' ? 'markers' : 'heatmap'))}
            style={[styles.toggleButton, dark_mode ? styles.toggleButtonDark : styles.toggleButtonLight]}
          >
            <Text style={[styles.toggleButtonText, dark_mode && styles.toggleButtonTextDark]}>
              {viewMode === 'heatmap' ? '📍 Show Markers' : '🟢 Show Heatmap'}
            </Text>
          </TouchableOpacity>
        </View>
        </View>
      )}

      {/* Crime detail popup */}
      <Modal
        visible={selectedMarker !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedMarker(null)}
      >
        {/* Tap outside the card to close */}
        <Pressable style={styles.modalBackdrop} onPress={() => setSelectedMarker(null)}>
          {/* Taps inside the card stay inside */}
        <Pressable
          style={[styles.modalCard, dark_mode ? styles.modalCardDark : styles.modalCardLight]}
          onPress={(e) => e.stopPropagation()}
        >
            {selectedMarker && (
              <>
              {/* Case number, date and close button */}
              <View style={styles.modalHeader}>
                <View style={{ flex: 1 }}>
                <Text style={[styles.modalTitle, dark_mode && styles.modalTitleDark]}>
                  Case #{selectedMarker.oca_number ?? 'Unknown'}
                </Text>
                <Text style={[styles.modalSubtitle, dark_mode && styles.modalSubtitleDark]}>
                  {formatDateTime(selectedMarker.date_reported, selectedMarker.time_reported)}
                </Text>
                </View>
                <TouchableOpacity onPress={() => setSelectedMarker(null)} style={styles.closeButton} hitSlop={10}>
                  <Text style={[styles.closeButtonText, dark_mode && styles.closeButtonTextDark]}>✕</Text>
                </TouchableOpacity>
              </View>

                {/* Only shown when location data exists */}
                {selectedMarker.location && (
                  <View style={styles.locationBlock}>
                    <Text style={[styles.locationLabel, dark_mode && styles.locationLabelDark]}>LOCATION</Text>
                    <Text style={[styles.locationValue, dark_mode && styles.locationValueDark]}>
                      {selectedMarker.location}
                    </Text>
                  </View>
                )}

                {/* Label pluralizes for multiple offenses */}
                <Text style={[styles.sectionHeader, dark_mode && styles.sectionHeaderDark]}>
                  {selectedMarker.offenses.length === 1 ? 'OFFENSE' : `OFFENSES (${selectedMarker.offenses.length})`}
                </Text>

                {/* One row per offense on this case */}
                <ScrollView style={styles.offenseList}>
                  {selectedMarker.offenses.map((offense, idx) => (
                    <View
                      key={offense.id}
                      style={[
                        styles.offenseItem,
                        dark_mode && styles.offenseItemDark,
                        idx === selectedMarker.offenses.length - 1 && styles.offenseItemLast,
                      ]}
                    >
                      {/* Dot color reflects severity */}
                      <View style={[styles.severityDot, { backgroundColor: getSeverityColor(offense.severity) }]} />
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.offenseTitle, dark_mode && styles.offenseTitleDark]}>
                          {offense.description ?? 'Unknown offense'}
                        </Text>
                        {/* Only shown when disposition exists */}
                        {offense.disposition && (
                          <Text style={[styles.offenseDisposition, dark_mode && styles.offenseDispositionDark]}>
                            {offense.disposition}
                          </Text>
                        )}
                      </View>
              </View>
            ))}
          </ScrollView>
        </>
      )}
    </Pressable>
  </Pressable>
</Modal>
</View>
    </SafeAreaProvider>
  );
};

//Stylesheet for each component
const styles = StyleSheet.create({
  header: {
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FFF',
    minHeight: 45,
    paddingBottom:15,
  },
  header_text: {
    color: '#111',
    fontSize: 22,
    fontWeight: 'bold',
  },
  header_textDark: {
    color: '#FFFFFF'
  },
  headerLight: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#e5e5e5',
  },
  headerDark: {
    backgroundColor: '#1c1c1e',
    borderBottomWidth: 1,
    borderBottomColor: '#2c2c2e',
  },
  container: {
    flex: 1,
  },
  containerDark: {
    backgroundColor: '#111',
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  loadingText: {
    color: '#555',
    fontSize: 15,
  },
  loadingTextDark: {
    color: '#fff'
  },
  map: {
    flex: 1,
  },
  mapWrapper: {
    flex: 1,
  },

  // toggle button
  toggleContainer: {
    position: 'absolute',
    right: 16,
  },
  toggleButton: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 4,
  },
  toggleButtonLight: { backgroundColor: '#FFFFFF' },
  toggleButtonDark: { backgroundColor: '#2c2c2e' },
  toggleButtonText: { color: '#111', fontSize: 14, fontWeight: '600' },
  toggleButtonTextDark: { color: '#fff' },

  // Modal
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '75%',
    borderRadius: 16,
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 10,
    elevation: 8,
  },
  modalCardLight: { 
    backgroundColor: '#FFFFFF' 
  },
  modalCardDark: { backgroundColor: '#1c1c1e' },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 12 },
  modalTitle: { fontSize: 18, fontWeight: 'bold', color: '#111' },
  modalTitleDark: { color: '#fff' },
  modalSubtitle: { fontSize: 13, color: '#666', marginTop: 2 },
  modalSubtitleDark: { color: '#aaa' },

  //Close button when modal open
  closeButton: { paddingHorizontal: 8, paddingVertical: 2 },
  closeButtonText: { fontSize: 20, color: '#666', fontWeight: '600' },
  closeButtonTextDark: { color: '#aaa' },
  locationBlock: {
    marginBottom: 14,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#ddd',
  },

  // Location info
  locationLabel: { fontSize: 11, fontWeight: '700', color: '#888', letterSpacing: 0.5, marginBottom: 4 },
  locationLabelDark: { color: '#888' },
  locationValue: { fontSize: 14, color: '#222', lineHeight: 19 },
  locationValueDark: { color: '#e5e5e5' },

  sectionHeader: { fontSize: 11, fontWeight: '700', color: '#888', letterSpacing: 0.5, marginBottom: 8 },
  sectionHeaderDark: { color: '#888' },

  //Offense part
  offenseList: { maxHeight: 300 },
  offenseItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#eee',
    gap: 10,
  },
  offenseItemDark: { borderBottomColor: '#2c2c2e' },
  offenseItemLast: { borderBottomWidth: 0 },
  severityDot: { width: 10, height: 10, borderRadius: 5, marginTop: 5 },
  offenseTitle: { fontSize: 15, color: '#111', fontWeight: '500' },
  offenseTitleDark: { color: '#fff' },
  offenseDisposition: { fontSize: 12, color: '#666', marginTop: 2 },
  offenseDispositionDark: { color: '#aaa' },
});

export default MapScreen;