const theme = document.querySelector('#theme')
function setDarkMode(dark) {
  document.documentElement.classList.toggle('dark', dark)
  theme.setAttribute('aria-pressed', String(dark))
}

try {
  setDarkMode(localStorage.getItem('glint-theme') === 'dark')
} catch {
  // Storage can be disabled in private browsing.
}
theme.addEventListener('click', () => {
  const dark = !document.documentElement.classList.contains('dark')
  setDarkMode(dark)
  try {
    localStorage.setItem('glint-theme', dark ? 'dark' : 'light')
  } catch {
    // Keep the theme for this page only.
  }
})

const menu = document.querySelector('details')
document.addEventListener('click', event => {
  if (!menu.contains(event.target) || event.target.closest('a')) menu.open = false
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.open) {
    menu.open = false
    menu.querySelector('summary').focus()
  }
})

if (/Windows/i.test(navigator.userAgent)) {
  document.querySelectorAll('kbd span').forEach(key => { key.textContent = 'Alt' })
}

async function updateDownloads() {
  const response = await fetch('./latest.json', { cache: 'no-store' })
  if (!response.ok) return
  const { version, platforms } = await response.json()
  if (!/^\d+\.\d+\.\d+$/.test(version)) return

  const base = 'https://tbtparent-me.oss-cn-hangzhou.aliyuncs.com/Download/glint/'
  const links = document.querySelectorAll('[data-platform]')
  for (const link of links) {
    const platform = link.dataset.platform
    const installer = platforms?.[platform]?.installer
    const prefix = base + version + '/' + platform + '/'
    const extension = platform.startsWith('darwin') ? '.dmg' : '.exe'
    if (typeof installer !== 'string' || !installer.startsWith(prefix) ||
        !installer.endsWith(extension) || new URL(installer).href !== installer) return
  }
  links.forEach(link => { link.href = platforms[link.dataset.platform].installer })
  document.querySelectorAll('[data-version]').forEach(label => { label.textContent = 'v' + version })
}

updateDownloads().catch(() => {
  // Keep the bundled download links when the release manifest is unavailable.
})
