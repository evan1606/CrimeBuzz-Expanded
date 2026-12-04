Note: An additional way to run the project other than using the Android Studio Emulator/iOS emulator is to 
download the Expo Go app on iOS or Android and scan the QR code returned after using the 'npx expo start'
command. This will help better leverage the localization features in your phone than an emulator. If this
option is not available, select don't use my location to ensure that the default, hardcoded location can be used.


## Data collection for app
We collected the data by importing historical crime data stored CSV files 
into the Supabase PostgreSQL database using its import feature, and we scraped
the current crime information from the GTPD incident log. This data was used in
conducting the performance metric tests for our application.

## Notable files
   `./app/`:
      `./app/crimelist.tsx`: Generates a list of nearby recent crimes and allows the user to filter results
      `./app/safetyScore.tsx`: Calculates a safety score at the user's location based on historical crime prevalence
      `./app/map.tsx`: Displays the heatmap/markers representing historical crime prevalance 

   `./supabase/index.ts`: The web scraper that pulls recent crimes and inserts them into the Supabase database


## Run the app

1. Install dependencies

   ```bash
   npm install
   ```

2. Start the app

   ```bash
   npx expo start
   ```

In the output, you'll find options to open the app in a

- [development build](https://docs.expo.dev/develop/development-builds/introduction/)
- [Android emulator](https://docs.expo.dev/workflow/android-studio-emulator/)
- [iOS simulator](https://docs.expo.dev/workflow/ios-simulator/)
- [Expo Go](https://expo.dev/go), a limited sandbox for trying out app development with Expo