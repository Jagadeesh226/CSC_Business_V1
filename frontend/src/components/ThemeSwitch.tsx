import { useTheme, type ThemeChoice } from '../lib/theme'
import { Icon, type IconName } from './Icon'

const CHOICES: { value: ThemeChoice; label: string; icon: IconName }[] = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'system', label: 'Auto', icon: 'monitor' },
]

/** One button in the top bar: switches between light and dark (and remembers it). */
export function ThemeToggle() {
  const { theme, setChoice } = useTheme()
  const dark = theme === 'dark'
  return (
    <button
      type="button"
      className="btn header-icon-btn theme-toggle"
      aria-pressed={dark}
      title={dark ? 'Switch to light' : 'Switch to dark'}
      onClick={() => setChoice(dark ? 'light' : 'dark')}
    >
      <Icon name={dark ? 'sun' : 'moon'} />
      <span className="visually-hidden">Dark mode</span>
    </button>
  )
}

/** Light / Dark / Auto (follows the device), for the account menu. */
export function ThemeChoices() {
  const { choice, setChoice } = useTheme()
  return (
    <fieldset className="theme-choices">
      <legend>Theme</legend>
      <div className="segmented">
        {CHOICES.map((c) => (
          <label key={c.value} className="segment">
            <input type="radio" name="theme" value={c.value} checked={choice === c.value} onChange={() => setChoice(c.value)} />
            <Icon name={c.icon} />
            <span>{c.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
