import * as Location from 'expo-location';
import { supabase } from '@/lib/supabase';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColorScheme } from 'react-native';
import React, {useEffect, useState} from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TouchableOpacity, View, Modal, ScrollView} from 'react-native';
import { Calendar } from 'react-native-calendars';

// What I want to include for each nearby crime
type Crime = {
    id: string,
    oca_number: string,
    offense_code?: string | null,
    offense_description: string,
    incident_from_date?: Date,
    date_reported?: string | null,
    case_status?: string,
    disposition?: string,
    location_landmark?: string | null,
    location?: string | null,
    severity: number | null,
    offense_code_lookup?: {
        severity?: number | null;
        crime_category?: string | null;
        crime_label?: string | null;
    } | null;
};

type CrimeDist = Crime & {
    distanceMiles: number;
    source: 'incident_log' | 'current_crime';
};

// Filters i want, 0 for sev = all
const filter = [0.25, 0.5, 0.75, 1];
const sev_options = [0, 1, 2, 3, 4, 5];

// Haversine formula for earth coords
const getDistMiles = (
    latitude1: number, longitude1: number, latitude2: number, longitude2: number
): number => {
    const radius = 3959; // Earth's radius
    const delta_lat_rads = (latitude2 - latitude1) * (Math.PI/180);
    const delta_long_rads = (longitude2 - longitude1) * (Math.PI/180);
    const a = (Math.sin(delta_lat_rads/2) ** 2) + (Math.cos(latitude1 * (Math.PI/180))) * Math.cos(latitude2 * (Math.PI/180)) * (Math.sin(delta_long_rads/2) ** 2);
    const result = 2 * Math.atan2(Math.sqrt(a), Math.sqrt((1 - a)));
    return result * radius;
}

// Color of severity value
const severityColor = (
    severity?:number | null
): string => {
    switch(severity) {
        case 1: return '#0ed80e'
        case 2: return '#8fe08f'
        case 3: return '#c6c604'
        case 4: return '#FFA500'
        case 5: return '#FF0000'
        default: return '#888888'
    }
}

// Number to label for crime severity
const severityLabel = (
    severity?:number | null
): string => {
    switch(severity) {
        case 0: return 'All'
        case 1: return 'Low'
        case 2: return 'Mild'
        case 3: return 'Medium'
        case 4: return 'High'
        case 5: return 'Very High'
        default: return 'Unknown'
    }
}

// Date to string converter
const date_processing = (date: Date | string): string => {
    const d = new Date(date);
    return d.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'});
};

export default function CrimeListScreen() {
    const [crimes, setCrimes] = useState<CrimeDist[]>([]);
    const [filtered, setFiltered] = useState<CrimeDist[]>([]);
    const [userLocation, setUserLocation] = useState<{latitude: number, longitude:number} | null>(null);
    const [loading, setLoading] = useState(true);
    const [filterVisible, setFilterVisible] = useState(false);

    // Filter parts - selected values
    const [selectedRadius, setSelectedRadius] = useState<number>(0.25);
    const [selectedSeverity, setSelectedSeverity] = useState<number>(0);
    const [selectedCategory, setSelectedCategory] = useState<string>('All');
    const [startDate, setStartDate] = useState<Date>(new Date(0));
    const [endDate, setEndDate] = useState<Date>(new Date());

    // Stuff in the modal when setting filter
    const [tempRadius, setTempRadius] = useState<number>(0.25);
    const [tempSeverity, setTempSeverity] = useState<number>(0);
    const [tempStartDate, setTempStartDate] = useState<Date>(new Date(0));
    const [tempEndDate, setTempEndDate] = useState<Date>(new Date());
    const [tempCategory, setTempCategory] = useState<string>('All');

    // Calendar parts
    const [showCalendar, setShowCalendar] = useState(false);
    const [pickingEndDate, setPickingEndDate] = useState(false);

    // Categories pulled from the db
    const [categoryOptions, setCategoryOptions] = useState<string[]>(['All']);

    // Align to phone settings
    const insets = useSafeAreaInsets();
    const color_scheme = useColorScheme();
    const dark_mode = color_scheme == "dark";

    //Filtering portions
    const activeFilter = (selectedRadius !== 0.25 ? 1 : 0) +
    (selectedSeverity !== 0 ? 1 : 0)
    + (startDate.getTime() !== new Date(0).getTime() ? 1 : 0) +
      (endDate.toDateString() !== new Date().toDateString() ? 1 : 0) +
      (selectedCategory !== 'All' ? 1 : 0);

    //filter helpers
    const openModal = () => {
      setTempRadius(selectedRadius);
      setTempSeverity(selectedSeverity);
      setTempStartDate(startDate);
      setTempEndDate(endDate);
      setTempCategory(selectedCategory);
      setFilterVisible(true);
    };

    const apply_filters = () => {
      setSelectedRadius(tempRadius);
      setSelectedSeverity(tempSeverity);
      setStartDate(tempStartDate);
      setEndDate(tempEndDate);
      setSelectedCategory(tempCategory);
      setFilterVisible(false);
    };

    const reset_filters = () => {
      setTempRadius(0.25);
      setTempSeverity(0);
      setTempStartDate(new Date(0));
      setTempEndDate(new Date());
      setTempCategory('All');
    }

    // Fetch all crimes from supabase db
    const getCrimesSupabase = async (userLatitude: number, userLongitude: number) => {
      setLoading(true);
      const records_at_a_time = 1000;
      let incidentResult: any[] = [];
      let incident_start = 0;
      let incident_runner = true;
      while (incident_runner) {
        const {data, error} = await supabase
          .from('incident_log')
          .select(`
            id,
            oca_number,
            offense_code,
            offense_description,
            incident_from_date,
            case_status,
            location_landmark,
            location_longitude,
            location_latitude,
            offense_code_lookup (
              severity,
              crime_category,
              crime_label
            )
          `)
          .not('location_latitude', 'is', null)
          .not('location_longitude', 'is', null)
          .order('incident_from_date', { ascending: false }).range(incident_start, incident_start + records_at_a_time - 1)

        
        if (error) {
            console.error('Error getting crimes:', error.message);
            setLoading(false);
            return;
        }

        incidentResult = [...incidentResult, ...(data ?? [])];
        if (!data || data.length < records_at_a_time) {
          incident_runner = false;
        } else {
          incident_start += records_at_a_time;
        }
      }

      let currentCrimeResult: any[] = [];
      let current_start = 0;
      let current_run = true;

      while(current_run) {
        const {data, error} = await supabase
        .from('current_crime').select(`
        id,
        oca_number,
        offense_description,
        date_reported,
        location,
        location_latitude,
        location_longitude,
        disposition,
        severity
        `)
        .not('location_latitude', 'is', null)
        .not('location_longitude', 'is', null)
        .order('date_reported', { ascending: false })
        .range(current_start, current_start + records_at_a_time - 1);


        if (error) {
            console.error('Error getting crimes:', error.message);
            setLoading(false);
            return;
        }

        currentCrimeResult = [...currentCrimeResult, ...(data ?? [])];
        if (!data || data.length < records_at_a_time) {
          current_run = false;
        } else {
          current_start = current_start + records_at_a_time;
        }
      }

        //Here, we can calculate distance to ensure it fits within the radius
        // Normalize incident_log rows
        const incidentRows: CrimeDist[] = (incidentResult).map((row: any) => ({
          ...row,
          source: 'incident_log' as const,
          distanceMiles: getDistMiles(
            userLatitude, userLongitude,
            Number(row.location_latitude),
            Number(row.location_longitude)
          ),
        }));

        // Normalize current_crime rows to match the same shape
        const currentCrimeRows: CrimeDist[] = (currentCrimeResult).map((row: any) => ({
          id: row.id,
          oca_number: row.oca_number,
          offense_description: row.offense_description,
          date_reported: row.date_reported,
          incident_from_date: row.date_reported,
          case_status: row.disposition ?? 'Unknown',
          location_landmark: row.location ?? '',
          severity: row.severity,
          offense_code_lookup: null, // Join doesn't exist
          source: 'current_crime' as const,
          distanceMiles: getDistMiles(
            userLatitude, userLongitude,
            Number(row.location_latitude),
            Number(row.location_longitude)
          ),
        }));

        // Merge and sort by distance
        const combined = [...incidentRows, ...currentCrimeRows];

        const valid = combined.filter(
          (c) => !Number.isNaN(c.distanceMiles)
        );

        const merged = valid.sort(
          (a, b) => a.distanceMiles - b.distanceMiles
        );

        setCrimes(merged);
        setLoading(false);
    };
    // Extracting cats from crimes, set removes duplicates
    useEffect(() => {
      const categories = crimes.map(c => c.offense_code_lookup?.crime_category).filter(Boolean) as string[];
      const uniqueCategories = new Set(categories);
      const cats = ['All', ...uniqueCategories].sort();
      setCategoryOptions(cats);
    }, [crimes]);

    // Sets filter, Will change if the filter changes due to the dependency array at the end of function
    useEffect(() => {
        const filtered_out = crimes.filter(c => {
          const inTheRad = c.distanceMiles <= selectedRadius;
          const severity = c.offense_code_lookup?.severity ?? c.severity;
          const sevMatch = selectedSeverity === 0 || severity === selectedSeverity;
          const dateStr = c.incident_from_date ?? c.date_reported;
          const date = dateStr ? new Date(dateStr) : null;
          const inDateRange = date !== null && date >= startDate && date <= endDate;
          const correctCategory = selectedCategory === 'All' || c.offense_code_lookup?.crime_category === selectedCategory;

          return ( inTheRad && sevMatch && inDateRange && correctCategory);
        });
        setFiltered(filtered_out);
    }, [selectedRadius, selectedSeverity, startDate, endDate, selectedCategory, crimes]);

    // Function will get the users location, set it, and try to fetch all of the crimes
    useEffect(() => {
        const init = async () => {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') {
            // Use GT campus if permission not given
            await getCrimesSupabase(33.778206, -84.397857);
            return;
        }

        const location = await Location.getCurrentPositionAsync({});
        const latitude = location.coords.latitude;
        const longitude = location.coords.longitude;
        setUserLocation({ latitude, longitude });
        await getCrimesSupabase(latitude, longitude);
        };

        init();
    }, []);

    //Crime card generation
    const card_gen = ({ item }: { item: CrimeDist }) => {
    const severity = item.offense_code_lookup?.severity ?? item.severity;
    const sevColor = severityColor(severity);
    return (
      <View style={[styles.card, dark_mode && styles.cardDark]}>
        {/* Left bar color reflects severity */}
      <View style={[styles.severityBar, { backgroundColor: sevColor }]} />
      <View style={styles.cardContent}>
        <View style={styles.cardHeader}>
          <Text style={[styles.offenseText, dark_mode && styles.textDark]} numberOfLines={2}>
            {item.offense_code_lookup?.crime_label ?? item.offense_description ?? 'Unknown Offense'}
          </Text>
          {/* Severity badge on the right */}
          <View style={[styles.severityBadge, { backgroundColor: sevColor }]}>
            <Text style={styles.severityBadgeText}>{severityLabel(severity)}</Text>
          </View>
        </View>

        {/* Category shown when available */}
        {item.offense_code_lookup?.crime_category && (
          <Text style={[styles.categoryText, dark_mode && styles.textMutedDark]}>
            {item.offense_code_lookup.crime_category}
          </Text>
        )}

        <View style={styles.cardFooter}>
        <Text style={[styles.metaText, dark_mode && styles.textMutedDark]}>
          {item.distanceMiles.toFixed(2)} mi away
        </Text>
        <Text style={[styles.metaText, dark_mode && styles.textMutedDark]}>
          {date_processing(item.incident_from_date ?? item.date_reported ?? '')}
        </Text>
        <Text style={[styles.metaText, dark_mode && styles.textMutedDark]}>
          {item.case_status ?? 'Unknown'}
        </Text>
        </View>

        {/* Landmark shown when available */}
        {item.location_landmark ? (
          <Text style={[styles.landmarkText, dark_mode && styles.textMutedDark]}>
            {item.location_landmark}
          </Text>
        ) : null}
      </View>
    </View>
  );
};

  return (
    <View style={[styles.container, dark_mode && styles.containerDark]}>

      {/* Header with title, crime count and filter button */}
      <View style={[
        styles.header,
        dark_mode ? styles.header_dark : styles.header_light,
        {paddingTop: insets.top + 10},
      ]}>
        <Text style={[styles.header_text, dark_mode && styles.headerTextDark]}>
          Nearby Crimes
        </Text>
        <Text style={[styles.subHeaderText, dark_mode && styles.textMutedDark]}>
          {filtered.length} crime{filtered.length !== 1 ? 's' : ''} within {selectedRadius} mi
        </Text>
        <TouchableOpacity
          style={[styles.filterButton, dark_mode && styles.filterButtonDark]}
          onPress={openModal}
        >
          {/* Shows count of active filters */}
          <Text style={[styles.filterButtonText, dark_mode && styles.filterButtonTextDark]}>
            Filters{activeFilter > 0 ? ` (${activeFilter})` : ''}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Loading state, empty state, or the crime list */}
      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={dark_mode ? '#fff' : '#555'} />
          <Text style={[styles.loadingText, dark_mode && styles.textMutedDark]}>
            Loading crimes...
          </Text>
        </View>
      ) : filtered.length === 0 ? (
        <View style={styles.loadingContainer}>
          <Text style={[styles.emptyText, dark_mode && styles.textDark]}>
            No crimes found within {selectedRadius} miles
          </Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          renderItem={card_gen}
          contentContainerStyle={[
            styles.listContent,
            {paddingBottom: insets.bottom + 16},
          ]}
          showsVerticalScrollIndicator={false}
        />
      )}
      {/* Filter bottom sheet modal */}
      <Modal
        visible={filterVisible}
        animationType="slide"
        transparent
        onRequestClose={() => { setFilterVisible(false); setShowCalendar(false); }}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, dark_mode && styles.modalSheetDark]}>

            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, dark_mode && styles.textDark]}>Filters</Text>
              <TouchableOpacity onPress={reset_filters}>
                <Text style={styles.resetText}>Reset</Text>
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>

              <Text style={[styles.filterSectionLabel, dark_mode && styles.textMutedDark]}>
                Distance
              </Text>
              <View style={styles.pillRow}>
                {filter.map((r) => (
                  <TouchableOpacity
                    key={r}
                    style={[styles.pill, dark_mode && styles.pillDark, tempRadius === r && styles.pillActive]}
                    onPress={() => setTempRadius(r)}
                  >
                    <Text style={[styles.pillText, dark_mode && styles.pillTextDark, tempRadius === r && styles.pillTextActive]}>
                      {r} mi
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={[styles.filterSectionLabel, dark_mode && styles.textMutedDark]}>
                Severity
              </Text>
              <View style={styles.pillRow}>
                {sev_options.map((s) => (
                  <TouchableOpacity
                    key={s}
                    style={[styles.pill, dark_mode && styles.pillDark, tempSeverity === s && styles.pillActive]}
                    onPress={() => setTempSeverity(s)}
                  >
                    <Text style={[styles.pillText, dark_mode && styles.pillTextDark, tempSeverity === s && styles.pillTextActive]}>
                      {severityLabel(s)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={[styles.filterSectionLabel, dark_mode && styles.textMutedDark]}>
                Date Range
              </Text>
              <View style={styles.dateRow}>
                <TouchableOpacity
                  style={[styles.dateButton, dark_mode && styles.dateButtonDark]}
                  onPress={() => { setPickingEndDate(false); setShowCalendar(!showCalendar); }}
                >
                  <Text style={[styles.dateLabel, dark_mode && styles.textMutedDark]}>From</Text>
                  <Text style={[styles.dateValue, dark_mode && styles.textDark]}>
                    {tempStartDate.getTime() === new Date(0).getTime()
                      ? 'Any'
                      : date_processing(tempStartDate)}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.dateButton, dark_mode && styles.dateButtonDark]}
                  onPress={() => { setPickingEndDate(true); setShowCalendar(!showCalendar); }}
                >
                  <Text style={[styles.dateLabel, dark_mode && styles.textMutedDark]}>To</Text>
                  <Text style={[styles.dateValue, dark_mode && styles.textDark]}>
                    {tempEndDate.toDateString() === new Date().toDateString()
                      ? 'Today'
                      : date_processing(tempEndDate)}
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Inline calendar shown when a date button is tapped */}
              {showCalendar && (
                <Calendar
                  theme={{
                    calendarBackground: dark_mode ? '#1c1c1e' : '#fff',
                    dayTextColor: dark_mode ? '#aaa' : '#111',
                    todayTextColor: '#ff4444',
                    textSectionTitleColor: dark_mode ? '#aaa' : '#555',
                    monthTextColor: dark_mode ? '#fff' : '#111',
                    arrowColor: '#ff4444',
                  }}
                  onDayPress={(day) => {
                    const picked = new Date(day.dateString + 'T00:00:00');
                    if (pickingEndDate) {
                      if (picked >= tempStartDate) setTempEndDate(picked);
                    } else {
                      if (picked <= tempEndDate) setTempStartDate(picked);
                    }
                    setShowCalendar(false);
                  }}
                />
              )}

              <Text style={[styles.filterSectionLabel, dark_mode && styles.textMutedDark]}>
                Crime Category
              </Text>
              {/* Horizontally scrollable category pills */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.pillRowScroll}
              >
                {categoryOptions.map((cat) => (
                  <TouchableOpacity
                    key={cat}
                    style={[styles.pill, dark_mode && styles.pillDark, tempCategory === cat && styles.pillActive]}
                    onPress={() => setTempCategory(cat)}
                  >
                    <Text style={[styles.pillText, dark_mode && styles.pillTextDark, tempCategory === cat && styles.pillTextActive]}>
                      {cat}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              <View style={{height: 24}} />
            </ScrollView>

            <TouchableOpacity style={styles.applyButton} onPress={apply_filters}>
              <Text style={styles.applyButtonText}>
                <Text style={styles.applyButtonText}>Apply Filters</Text>
              </Text>
            </TouchableOpacity>

          </View>
        </View>
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f5f5f5' },
  containerDark: { backgroundColor: '#111' },
  header: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingBottom: 12,
    minHeight: 44,
  },
  header_light: {
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e5e5e5',
  },
  header_dark: {
    backgroundColor: '#1c1c1e',
    borderBottomWidth: 1,
    borderBottomColor: '#2c2c2e',
  },
  header_text: { fontSize: 22, fontWeight: 'bold', color: '#111' },
  headerTextDark: { color: '#fff' },
  subHeaderText: { fontSize: 13, color: '#666', marginTop: 2 },
  filterButton: {
    position: 'absolute',
    right: 14,
    bottom: 12,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: '#f0f0f0',
  },
  filterButtonDark: { backgroundColor: '#2c2c2e' },
  filterButtonText: { fontSize: 12, fontWeight: '600', color: '#555' },
  filterButtonTextDark: { color: '#aaa' },
  listContent: { padding: 12, gap: 10 },
  card: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 12,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  cardDark: { backgroundColor: '#1c1c1e' },
  severityBar: { width: 5 },
  cardContent: { flex: 1, padding: 12, gap: 6 },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  offenseText: { flex: 1, fontSize: 15, fontWeight: '600', color: '#111' },
  textDark: { color: '#fff' },
  textMutedDark: { color: '#aaa' },
  severityBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  severityBadgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  categoryText: { fontSize: 12, color: '#666', fontStyle: 'italic' },
  cardFooter: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  metaText: { fontSize: 12, color: '#666' },
  landmarkText: { fontSize: 12, color: '#888' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
  loadingText: { fontSize: 15, color: '#555' },
  emptyText: { fontSize: 16, color: '#555', textAlign: 'center' },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  modalSheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 32,
    maxHeight: '85%',
  },
  modalSheetDark: { backgroundColor: '#1c1c1e' },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: { fontSize: 18, fontWeight: '700', color: '#111' },
  resetText: { fontSize: 14, color: '#ff4444', fontWeight: '600' },
  filterSectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#888',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 8,
    marginTop: 16,
  },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: '#f0f0f0',
  },
  pillDark: { backgroundColor: '#2c2c2e' },
  pillActive: { backgroundColor: '#ff4444' },
  pillText: { fontSize: 12, fontWeight: '600', color: '#555' },
  pillTextDark: { color: '#aaa' },
  pillTextActive: { color: '#fff' },
  applyButton: {
    backgroundColor: '#ff4444',
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
    marginTop: 16,
  },
  applyButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  dateRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 8,
  },
  dateButton: {
    flex: 1,
    backgroundColor: '#f0f0f0',
    borderRadius: 12,
    padding: 12,
    gap: 2,
  },
  dateButtonDark: { backgroundColor: '#2c2c2e' },
  dateLabel: {
    fontSize: 11,
    color: '#888',
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  dateValue: {
    fontSize: 14,
    fontWeight: '600',
    color: '#111',
  },
  pillRowScroll: {
    flexDirection: 'row',
    gap: 8,
    paddingBottom: 4,
  },
});