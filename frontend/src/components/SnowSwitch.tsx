import { useSnow } from '../lib/snow/choice'
import { Icon } from './Icon'

/** Top bar button: snow on or off (remembered on this device). */
export function SnowToggle() {
  const { on, setOn } = useSnow()
  return (
    <button
      type="button"
      className="btn header-icon-btn snow-toggle"
      aria-pressed={on}
      title={on ? 'Stop the snow' : 'Let it snow'}
      onClick={() => setOn(!on)}
    >
      <Icon name="snow" />
      <span className="visually-hidden">Snow</span>
    </button>
  )
}

/** On / Off for the account menu, where phones find it. */
export function SnowChoices() {
  const { on, setOn } = useSnow()
  return (
    <fieldset className="theme-choices">
      <legend>Snow</legend>
      <div className="segmented">
        {[true, false].map((v) => (
          <label key={String(v)} className="segment">
            <input type="radio" name="snow" checked={on === v} onChange={() => setOn(v)} />
            <span>{v ? 'On' : 'Off'}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
