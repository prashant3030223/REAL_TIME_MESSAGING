import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.connectsphere.app",
  appName: "Connect Sphere",
  webDir: "apps/web/dist",
  server: {
    androidScheme: "https",
    iosScheme: "capacitor",
  },
  ios: {
    handleApplicationNotifications: false,
  },
  plugins: {
    Keyboard: {
      resize: "body",
    },
    SplashScreen: {
      launchAutoHide: false,
      backgroundColor: "#070d12",
      showSpinner: false,
    },
  },
};

export default config;
