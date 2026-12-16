/** A daily time window. An end earlier than the start runs past midnight; equal start and end is all day. */
export interface TimeWindow {
  /** "HH:MM", 24h */
  start: string;
  end: string;
  timezone: string;
  /** 0 = Sunday … 6 = Saturday; empty means every day */
  days?: number[];
}

/** A display off time; disabled ones stay saved but don't apply */
export interface OffWindow extends TimeWindow {
  enabled: boolean;
}

// Device types
export interface Device {
  id: string;
  name: string;
  macAddress?: string;
  createdAt: string;
  updatedAt?: string;
  lastSeen?: string | null;
  /** 5-100 (%) */
  brightness: number;
  /** Power switch */
  displayOn: boolean;
  /** The display is off inside any enabled one of these */
  offSchedule: OffWindow[];
  /** Power switch and schedule combined: whether the panel is lit right now */
  isOn: boolean;
  /** Index of the off window in effect right now, or null */
  offBy: number | null;
}

export interface DisplaySettingsUpdate {
  brightness?: number;
  displayOn?: boolean;
  offSchedule?: OffWindow[];
}

// Widget types
export type WidgetType = 'transit' | 'message' | 'clock' | 'countdown' | 'spotify' | 'pixelart' | 'agents';


export interface BaseWidget {
  id: number;
  deviceId: string;
  type: WidgetType;
  displayOrder: number;
  duration: number;
  enabled: boolean;
  /** While this widget is visible, the board shows only show-only widgets */
  showOnly: boolean;
  /** null = always on; scheduled widgets replace always-on ones during their window */
  schedule: TimeWindow | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransitWidget extends BaseWidget {
  type: 'transit';
  config: {
    subscriptionIds?: number[];
    showOriginInitials?: boolean;
  };
}

export interface MessageWidget extends BaseWidget {
  type: 'message';
  config: {
    text: string;
    color: string;
    scroll: boolean;
  };
}

export interface ClockWidget extends BaseWidget {
  type: 'clock';
  config: {
    format: '12h' | '24h';
    showDate: boolean;
    timezone: string;
    style?: 'text' | 'sky';
    showWeather?: boolean;
    temperatureUnit?: 'F' | 'C';
    latitude?: number;
    longitude?: number;
    locationName?: string;
  };
}

export interface CountdownWidget extends BaseWidget {
  type: 'countdown';
  config: {
    message: string;
    color?: string;
    /** ISO date-time the countdown ends */
    target: string;
    /** Used for the target date shown on the board */
    timezone?: string;
  };
}

export interface SpotifyWidget extends BaseWidget {
  type: 'spotify';
  config: {
    /** Title color; the artist is always gray */
    color?: string;
    showProgress?: boolean;
    /** Edge of the board the progress bar sits on; defaults to top */
    progressPosition?: 'top' | 'bottom';
    /** How album art is drawn: chunky blocks (default) or every pixel */
    artStyle?: 'pixel' | 'detail';
    /** Square album art (default) or a spinning CD */
    artShape?: 'square' | 'cd';
    /** Blocks across the art in the pixel style: 4, 8 or 16; unset uses the backend default */
    artBlocks?: 4 | 8 | 16;
  };
}

export interface ArtFrame {
  /** base64 of width*height palette indices */
  pixels: string;
  delayMs: number;
}

/** A GIF converted by the backend, ready to be a Pixel Art widget's config. */
export interface GifArt {
  width: number;
  height: number;
  background: string;
  palette: string[];
  frames: ArtFrame[];
  loop: boolean;
}

export interface GifImportResult {
  config: GifArt;
  /** What was reduced to fit the board, in plain words */
  warnings: string[];
  /** Size of the clip on the wire */
  bytes: number;
  seconds: number;
}

export type GifFit = 'contain' | 'cover' | 'stretch';

export interface PixelArtWidget extends BaseWidget {
  type: 'pixelart';
  config: {
    width: number;
    height: number;
    /** Color around art smaller than the board; same as palette[0] */
    background?: string;
    /** "#RRGGBB" colors, at most 256 */
    palette: string[];
    /** base64 of width*height bytes: palette index per pixel, row-major from the top-left */
    pixels?: string;
    /** An animation (imported GIF) instead of `pixels`: frames share the palette and size */
    frames?: ArtFrame[];
    /** Whether an animation repeats for as long as the widget is on screen; defaults to true */
    loop?: boolean;
  };
}

export interface AgentsWidget extends BaseWidget {
  type: 'agents';
  config: {
    /** attention (default): needs you or finished; active: anything not idle; any: any session at all; always */
    showWhen?: 'attention' | 'active' | 'any' | 'always';
    /** detail (default): a page per session with its state and time; grid: four per page */
    layout?: 'detail' | 'grid';
  };
}

/** Whether the backend's one Spotify account is set up (never includes tokens) */
export interface SpotifyStatus {
  /** SPOTIFY_CLIENT_ID is set on the backend */
  configured: boolean;
  connected: boolean;
  displayName: string | null;
}

export type Widget = TransitWidget | MessageWidget | ClockWidget | CountdownWidget | SpotifyWidget | PixelArtWidget | AgentsWidget;

// Widget config types for creation/update
export type WidgetConfig = 
  | TransitWidget['config']
  | MessageWidget['config']
  | ClockWidget['config']
  | CountdownWidget['config']
  | SpotifyWidget['config']
  | PixelArtWidget['config']
  | AgentsWidget['config'];

export interface CreateWidgetRequest {
  type: WidgetType;
  config: WidgetConfig;
  duration?: number;
  enabled?: boolean;
  showOnly?: boolean;
  schedule?: TimeWindow | null;
}

export interface UpdateWidgetRequest {
  config?: WidgetConfig;
  duration?: number;
  enabled?: boolean;
  showOnly?: boolean;
  schedule?: TimeWindow | null;
}

// Subscription types
export interface Subscription {
  id: number;
  deviceId: string;
  stopId: string;
  routeId: string;
  direction: number;
  stopName: string;
  createdAt: string;
}

// Microcontroller serial console
export interface LogLine {
  id: number;
  ts: string;
  source: 'device' | 'system';
  text: string;
}

export interface SerialStatus {
  enabled: boolean;
  connected: boolean;
  port: string | null;
}
