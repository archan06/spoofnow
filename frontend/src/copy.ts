// Every string the UI shows. Sentence case, active voice, named from the user's side.
// An action keeps its name: "Change location" -> "Location changed."

export const copy = {
  app: { name: "SpoofNow" },

  search: {
    label: "Search places",
    placeholder: "Search or paste coordinates",
    placeholderRoute: "Search to add a stop",
    searching: "Searching…",
    noResults: "No places match. Try a city, an address, or coordinates like 48.8584, 2.2945.",
    coordinates: "Go to these coordinates",
    results: (n: number) => (n === 1 ? "1 result" : `${n} results`),
    failed: "Search isn't available right now. Check your internet connection.",
  },

  tabs: { label: "Panels", location: "Location", route: "Route", saved: "Saved", history: "History" },

  location: {
    empty: "Search for a place or click the map to drop a pin.",
    selected: "Selected spot",
    current: "Your iPhone is here",
    change: "Change location",
    changed: "Location changed.",
    restore: "Restore real location",
    restored: "Real location restored.",
    restoredHint: "If your iPhone still shows the old spot, restart it.",
    save: "Save place",
    saved: "Place saved.",
    copy: "Copy coordinates",
    copied: "Copied",
    working: "Changing location…",
  },

  route: {
    empty: "Add at least two stops. Search for a place or click the map.",
    stops: "Stops",
    removeStop: (name: string) => `Remove ${name}`,
    mode: "Travel by",
    walk: "Walk",
    cycle: "Cycle",
    drive: "Drive",
    speed: "Speed",
    loop: "Loop back to the first stop",
    jitter: "Add small GPS jitter",
    planning: "Finding a route…",
    noRoute: "No route between these stops. Try a different travel mode or move a stop.",
    summary: (dist: string, time: string) => `${dist}, about ${time}`,
    progress: (done: string, total: string, left: string) => `${done} of ${total}, ${left} left`,
    start: "Start route",
    started: "Route started.",
    pause: "Pause",
    resume: "Resume",
    stop: "Stop route",
    stopped: "Route stopped. Your iPhone stays at the last point.",
    finished: "Route finished.",
    clear: "Clear stops",
  },

  saved: {
    empty: "No saved places yet. Search for a place and save it.",
    goThere: (name: string) => `Change location to ${name}`,
    rename: "Rename",
    renameLabel: (name: string) => `New name for ${name}`,
    delete: "Delete",
    deleted: "Place deleted.",
    save: "Save",
    cancel: "Cancel",
  },

  history: {
    empty: "Places you change to show up here.",
    reuse: (name: string) => `Select ${name}`,
    clear: "Clear history",
    cleared: "History cleared.",
    scheduled: "Scheduled",
  },

  schedule: {
    open: "Schedule for later",
    label: "When",
    confirm: "Schedule",
    location: (name: string) => `Change location to ${name}`,
    route: (n: number) => `Start route with ${n} stops`,
    added: "Scheduled.",
    remove: "Cancel scheduled change",
    pastTime: "Pick a time in the future.",
  },

  device: {
    disconnected: "No iPhone connected",
    disconnectedHint: "Connect it with a USB cable and unlock it.",
    found: "Connected, not ready yet",
    connecting: "Getting your iPhone ready…",
    connectingHint: "Enter your Mac password if asked.",
    ready: "Ready",
    usb: "USB",
    wifi: "Wi-Fi",
    ios: (v: string) => `iOS ${v}`,
    connect: "Get ready",
    settings: "Settings",
  },

  settings: {
    title: "Settings",
    restoreOnQuit: "Restore real location when SpoofNow quits",
    autoReady: "Get my iPhone ready as soon as it's connected",
    units: "Speed units",
    kmh: "km/h",
    mph: "mph",
    theme: "Appearance",
    dark: "Dark",
    light: "Light",
    system: "System",
    wifi: "Allow Wi-Fi connection",
    wifiHint: "Lets SpoofNow reach your iPhone without a cable after this. Needs iOS 17.4 or later.",
    wifiOn: "Wi-Fi connection allowed. You can unplug the cable.",
    remote: "Phone remote",
    remoteToggle: "Control SpoofNow from your phone's browser",
    remoteHint: "Scan the code with your iPhone camera. Your phone must be on the same Wi-Fi as this Mac, or on Tailscale.",
    remoteTailscale: "Tailscale",
    remoteHomeWifi: "Home network",
    remoteNoLinks: "This Mac has no network address right now.",
    phoneAddress: "Phone's Tailscale address",
    phoneAddressHint: "Lets this Mac reach your iPhone away from home. Find it in the Tailscale app on your iPhone (starts with 100.). Leave empty to turn off.",
    phoneAddressSave: "Save address",
    phoneAddressSaved: "Phone address saved.",
    phoneAddressBad: "Enter an IPv4 address like 100.101.102.103.",
    close: "Done",
  },

  map: { label: "Map. Click to pick a spot.", zoomIn: "Zoom in", zoomOut: "Zoom out" },

  shortcuts: { search: "⌘K", change: "⌘↵" },

  // Device errors, keyed by the backend's error code. Each says what happened and how to fix it.
  errors: {
    no_device: "No iPhone found. Connect it with a USB cable and unlock it.",
    locked: "iPhone is locked. Unlock it to continue.",
    pairing_denied: "Pairing was declined. Unplug the iPhone, plug it back in and tap Trust.",
    not_trusted: "Tap Trust on your iPhone and enter its passcode, then try again.",
    developer_mode_off:
      "Developer Mode is off. Turn it on in Settings > Privacy & Security > Developer Mode, then restart your iPhone.",
    no_disk_image: "No developer image found for this iOS version. Check your internet connection and try again.",
    tunnel_down: "The connection to your iPhone closed. Try again and enter your Mac password when asked.",
    tunnel_cancelled: "Connecting needs your Mac password. Try again to enter it.",
    tunnel_failed: "Couldn't open a connection to your iPhone. Quit SpoofNow and open it again.",
    tunnel_timeout: "Your iPhone didn't answer. Unlock it, keep it connected, then try again.",
    mount_timeout: "Your iPhone didn't finish setting up its developer tools. Unlock it, unplug and replug the cable, then try again.",
    usbmuxd_down: "Your Mac can't see USB devices right now. Reconnect the cable, or restart the Mac.",
    connection_lost: "Lost the connection to your iPhone. Check the cable or Wi-Fi, then try again.",
    bad_coordinates: "Those coordinates are out of range. Latitude goes from -90 to 90, longitude from -180 to 180.",
    route_failed: "Couldn't reach the routing service. Check your internet connection.",
    no_route: "No route between these stops. Try a different travel mode or move a stop.",
    search_failed: "Search isn't available right now. Check your internet connection.",
    offline: "SpoofNow can't reach its background service. Quit and open it again.",
    unknown: "Something went wrong talking to your iPhone. Unplug it, plug it back in and try again.",
  } as Record<string, string>,
}

export function errorText(code: string | undefined, fallback?: string) {
  return (code && copy.errors[code]) || fallback || copy.errors.unknown
}
