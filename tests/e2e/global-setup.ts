// The suites select interface text in Chinese, so every Electron launch has to see the same
// catalogue regardless of the account language of the machine running it. EASYSHOT_LOCALE pins
// the operating-system language tag; each spec spreads process.env into its own launch.
export default function pinLocale(): void {
  process.env.EASYSHOT_LOCALE = process.env.EASYSHOT_LOCALE?.trim() || 'zh-CN';
}
