import { currentLocale } from './locale-state.ts';

// The history rows used to pin 'zh-CN', which left English users reading Chinese dates. Resolving
// against the interface language keeps the Chinese strings byte-identical and gives English the
// order its readers expect (10/27/2026, 02:05 PM).
export function formatDate(value: number | string): string { return new Date(value).toLocaleDateString(currentLocale()); }
export function formatTime(value: number | string): string { return new Date(value).toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' }); }
export function formatDateTime(value: number | string): string { return new Date(value).toLocaleString(currentLocale()); }
