export type PageMode = 'single' | 'double';

export type SinglePageMode = 'zoom' | 'booklet';

export type Direction = 'ltr' | 'rtl';

export type ThemeMode = 'light' | 'dark' | 'auto';

export type ResolvedTheme = 'light' | 'dark';

export type EngineKind = 'webgl' | 'css';

export type ControlsPosition = 'top' | 'bottom' | 'hide';

export type ActiveSidebar = 'none' | 'outline' | 'thumbnails';

export interface OutlineNode {
  title: string;
  dest: string | unknown[] | null;
  url?: string | null;
  pageNumber?: number | null;
  items: OutlineNode[];
}

export interface FlipbookOptions {
  /** PDF source URL or binary data */
  source: string | Uint8Array | ArrayBuffer;
  /** Initial page (1-based) */
  openPage?: number;
  /** Preferred rendering engine; defaults to 'auto' (WebGL2 with CSS 3D fallback) */
  engine?: 'auto' | EngineKind;
  /** Page spread mode */
  pageMode?: PageMode | 'auto';
  /** Single page behavior */
  singlePageMode?: SinglePageMode;
  /** Reading direction */
  direction?: Direction;
  /** Initial theme */
  theme?: ThemeMode;
  /** Flip animation duration in milliseconds */
  duration?: number;
  /** Page curl stiffness (0 = rigid/hard, higher = softer curl) */
  stiffness?: number;
  /** Hard cover configuration: 'none' | 'cover' | 'all' */
  hard?: 'none' | 'cover' | 'all';
  /** Background image URL for the stage */
  backgroundImage?: string;
  /** Background color */
  backgroundColor?: string;
  /** Transparent stage background */
  transparent?: boolean;
  /** Enable page-turn sound */
  soundEnable?: boolean;
  /** Sound file URL */
  soundFile?: string;
  /** Enable PDF download button */
  enableDownload?: boolean;
  /** Enable PDF text search */
  search?: boolean;
  /** Enable text & annotation layers */
  enableAnnotation?: boolean;
  /** Enable scroll wheel zoom */
  scrollWheel?: boolean;
  /** Zoom multiplier per step */
  zoomRatio?: number;
  /** Maximum devicePixelRatio cap for PDF page textures */
  maxDpr?: number;
  /** Maximum texture dimension (width/height) in pixels */
  maxTextureSize?: number;
  /** Texture cache memory budget in bytes */
  cacheBudgetBytes?: number;
  /** Auto-play interval in ms */
  autoPlayDuration?: number;
  /** Enable auto-play button */
  autoPlay?: boolean;
  /** Start auto-play immediately */
  autoPlayStart?: boolean;
  /** Controls bar position */
  controlsPosition?: ControlsPosition;
  /** Auto open outline sidebar on load */
  autoEnableOutline?: boolean;
  /** Auto open thumbnail sidebar on load */
  autoEnableThumbnail?: boolean;
  /** cMap URL for PDF.js */
  cMapUrl?: string;
  /** Document title */
  title?: string;
  /** Enable floating contact widget (demo app) */
  showContactWidget?: boolean;
  /** Callback when current page changes */
  onPageChange?: (page: number, totalPages: number) => void;
  /** Callback when document is ready */
  onReady?: (totalPages: number) => void;
}
