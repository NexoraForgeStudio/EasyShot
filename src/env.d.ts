import type { DesktopAPI } from './shared/model';

declare global {
  interface Window { easyshot: DesktopAPI }
}
