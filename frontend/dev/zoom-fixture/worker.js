// Test-only extension: Playwright uses chrome.tabs.setZoom to verify real browser
// zoom, rather than CSS zoom, device emulation or a screenshot resize.
chrome.runtime.onInstalled.addListener(() => {})
