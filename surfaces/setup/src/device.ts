/** How a device is told to trust a certificate, by what it runs. */
export type DeviceKind = "android" | "ios" | "linux" | "mac" | "windows";

export function deviceKind(userAgent: string, touchPoints: number): DeviceKind {
  if (/iPhone|iPad|iPod/u.test(userAgent) || (/Macintosh/u.test(userAgent) && touchPoints > 1)) {
    return "ios"; // An iPad says that it is a Mac.
  }
  return /Android/u.test(userAgent)
    ? "android"
    : /Windows/u.test(userAgent)
      ? "windows"
      : /Macintosh/u.test(userAgent)
        ? "mac"
        : "linux";
}

interface TrustStep {
  readonly title: string;
  readonly how?: string;
}
interface Trust {
  /** What a person calls it. */
  readonly device: "computer" | "phone";
  readonly steps: readonly TrustStep[];
}

const DOWNLOAD: TrustStep = { title: "Download the certificate" };

export const TRUST: Readonly<Record<DeviceKind, Trust>> = {
  android: {
    device: "phone",
    steps: [
      DOWNLOAD,
      {
        how: "In Settings, search for CA certificate, then tap Install anyway.",
        title: "Install it",
      },
      { how: "Pick the file you downloaded.", title: "Choose the file" },
    ],
  },
  ios: {
    device: "phone",
    steps: [
      DOWNLOAD,
      { how: "Open Settings, tap Profile Downloaded, then Install.", title: "Install it" },
      { how: "Settings, General, About, Certificate Trust Settings.", title: "Turn it on" },
    ],
  },
  linux: {
    device: "computer",
    steps: [
      DOWNLOAD,
      { how: "In your browser's settings, search for certificates.", title: "Find the list" },
      { how: "Under Authorities, import the file and trust it for websites.", title: "Add it" },
    ],
  },
  mac: {
    device: "computer",
    steps: [
      DOWNLOAD,
      { how: "Open the file and add it to the login keychain.", title: "Install it" },
      {
        how: "In Keychain Access, open it, then Trust, and choose Always Trust.",
        title: "Turn it on",
      },
    ],
  },
  windows: {
    device: "computer",
    steps: [
      DOWNLOAD,
      {
        how: "Open the file and choose Install Certificate, then Current User.",
        title: "Install it",
      },
      {
        how: "Choose Trusted Root Certification Authorities, then Finish.",
        title: "Put it in the right place",
      },
    ],
  },
};
