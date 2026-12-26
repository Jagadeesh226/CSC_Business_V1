/** One leg, turning at the hip; its hoof is on the snow line when it stands. */
function Leg({ x, y, part, far }: { x: number; y: number; part: string; far?: boolean }) {
  return (
    <g className={`leg ${part}`} style={{ transformOrigin: `${x}px ${y}px` }}>
      <path
        d={`M${x} ${y}L${x + 0.6} ${y + 13}L${x - 0.6} ${y + 28}`}
        fill="none"
        stroke={far ? 'var(--santa-deer-far)' : 'var(--santa-deer)'}
        strokeWidth="4.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d={`M${x - 3.2} ${y + 31.4}L${x - 2.6} ${y + 27.4}H${x + 1.8}L${x + 3} ${y + 31.4}Z`} fill="var(--santa-hoof)" />
    </g>
  )
}

function Reindeer({ x, lead }: { x: number; lead?: boolean }) {
  return (
    <g transform={`translate(${x} 0)`}>
      <g className={lead ? 'deer lead' : 'deer second'}>
        <Leg x={13} y={73} part="back" far />
        <Leg x={39} y={73} part="front" far />
        <path d="M7 60C2 56 2.4 51.6 6 52.4C8.6 53 9.6 56 10 58.4Z" fill="var(--santa-cream)" />
        <path d="M7.4 63.4C7.4 56.6 13 54 20.6 54.8C28 55.6 33 54.6 37.6 52.6C44.6 50.6 47.6 57 47 64.4C46.4 72.4 41.6 77.4 34.6 77C28 76.6 24.4 75 18.6 76.6C11.6 78.2 7.4 71.4 7.4 63.4Z" fill="var(--santa-deer)" />
        <path d="M11 72.6C14 77.6 19 77 22 76C27 74.6 31 77 35.6 76.8C39.4 76.6 42.4 74.8 44.4 72.2C37 73.4 30 71.4 24 71.6C18.6 71.8 14 73.6 11 72.6Z" fill="var(--santa-cream)" opacity=".85" />
        <Leg x={16.6} y={73.4} part="back near" />
        <Leg x={42} y={73.4} part="front near" />
        <g className="head" style={{ transformOrigin: '42px 60px' }}>
          <path d="M33.4 57.4C38.6 51 42 44 43.6 36.4L55 40.6C53.4 49 51.6 58 47 65.6C42 67.6 35 64.6 33.4 57.4Z" fill="var(--santa-deer)" />
          <path d="M44.6 63.4C49 58.6 51 52 52.6 45.6L55 42C54 51 51.6 59.6 47.2 65.6C46 66 44.6 65.2 44.6 63.4Z" fill="var(--santa-cream)" opacity=".85" />
          <g fill="none" stroke="var(--santa-antler)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M46.4 32.6C43 26 43.4 19 48 12.6M45 26.6C40.6 25.4 37 22 36.4 17.4M44.6 20.6C41.6 18.6 40.4 15.6 41 12.4" />
            <path d="M50.6 32.4C49.4 26.4 51.4 20.6 57 16.4M50 26.6C54 27 57.8 25.2 59.8 21.6" />
          </g>
          <path className="ear" style={{ transformOrigin: '45px 36px' }} d="M45.6 37.4C40.6 38 36.4 35.4 35 31.4C39.6 30.4 44.6 32 47 34.8Z" fill="var(--santa-deer-far)" />
          <path d="M43.6 38C43.6 32.4 48.6 29.6 53.6 31C57.4 32.2 59.6 35.4 63.6 37.6C67.4 39.6 68.8 42.4 67.4 45C65.8 47.8 61 47.6 57 46.8C50 46.4 43.8 44.6 43.6 38Z" fill="var(--santa-deer)" />
          <path d="M58.4 47C61.6 47.6 65.8 47.6 67.4 45C67.9 44.2 68 43.2 67.8 42.4C65 43.8 61 43.6 57.4 42.2C56.6 44 57 46 58.4 47Z" fill="var(--santa-cream)" opacity=".85" />
          <circle cx="54.6" cy="37" r="1.75" fill="#231a14" />
          <circle cx="55.2" cy="36.4" r=".55" fill="#fff" />
          {lead && <circle className="glow" cx="67" cy="40.4" r="7.5" fill="#e2482f" opacity=".22" />}
          <circle cx="67" cy="40.6" r={lead ? 3.3 : 2.4} fill={lead ? '#d8412a' : '#231a14'} />
          {lead && <circle cx="66.1" cy="39.5" r=".95" fill="#fff" opacity=".8" />}
          <path d="M35.6 55.6C39 60.6 45 63 50.4 61.8" fill="none" stroke="var(--santa-red)" strokeWidth="3.6" strokeLinecap="round" />
          <circle cx="47.4" cy="65.4" r="2.7" fill="var(--santa-gold)" />
          <path d="M46 66h2.8" stroke="var(--santa-gold-deep)" strokeWidth=".9" strokeLinecap="round" />
        </g>
        <path d="M24.6 54.8C26.6 61 26.6 70 24 76" fill="none" stroke="var(--santa-red)" strokeWidth="3" />
      </g>
    </g>
  )
}

/** Santa in his sleigh with two reindeer, looking right. The snow line is at 104 of 112. Decorative. */
export function SantaSleigh() {
  return (
    <svg viewBox="0 0 268 112" aria-hidden="true" focusable="false">
      <g className="reins" fill="none" stroke="var(--santa-rein)" strokeWidth="1.5" strokeLinecap="round">
        <path d="M78 63C96 70 112 66 134 62" />
        <path d="M134 62C156 60 180 66 206 62" />
        <path d="M96 84C112 82 120 74 134 68" />
      </g>
      <Reindeer x={182} lead />
      <Reindeer x={108} />
      <g className="sled">
        <path d="M12 101H86C99 101 105 92 99.4 85" fill="none" stroke="var(--santa-gold)" strokeWidth="3.6" strokeLinecap="round" />
        <path d="M27 88L24.6 100M72 88L75 100" stroke="var(--santa-gold-deep)" strokeWidth="3" strokeLinecap="round" />
        {/* the sack, behind him */}
        <path d="M14 62C6 52 6 38 16 32C21 29 25 30 28 33C38 32 45 42 43 56L40 66H17Z" fill="var(--santa-sack)" />
        <path d="M17.6 33.6C15.6 30 17 26.4 20.6 25.6C22 27 24.6 27 26 25.4C29 27 29.8 30.6 27.6 33.6C24 35.4 20.6 35.4 17.6 33.6Z" fill="var(--santa-sack)" />
        <path d="M17 34C20.6 36 24.6 36 28 33.8" fill="none" stroke="var(--santa-gold)" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M12.6 43C13 38.6 15.4 36.4 18 35.6" fill="none" stroke="#fff" strokeOpacity=".35" strokeWidth="2" strokeLinecap="round" />
        <g transform="translate(-8.6 -12.2) scale(1.16)">
          <g className="santa" style={{ transformOrigin: '54px 76px' }}>
            <path d="M38 78C36.4 62 41 50 53 48.6C65.6 47.4 72 58 71.6 78Z" fill="var(--santa-red)" />
            <path d="M38 78C37 68 38.6 59 43.6 53.6C42.8 62 44.6 71 48 78Z" fill="var(--santa-red-deep)" />
            {/* head */}
            <circle cx="57.6" cy="38" r="10.4" fill="var(--santa-skin)" />
            <path d="M46.6 37.4C45.8 49.4 51 58.6 59.6 59.4C67.6 60 71 51.6 69.4 42.4C66 45.4 62.6 43.6 61.4 42C57 45.4 50 43.6 46.6 37.4Z" fill="var(--santa-beard)" />
            <path d="M60.4 42.8C62.6 41 66.4 41 69.6 43.2C67.4 46.4 63 46.6 60.4 42.8Z" fill="#fff" />
            <circle cx="66.8" cy="40" r="2.3" fill="#d98a6c" />
            <circle cx="61.6" cy="36.6" r="1.35" fill="#231a14" />
            <path d="M59.6 33.4C60.6 32.4 62.4 32.2 63.6 32.8" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
            {/* hat */}
            <path d="M46.8 31.4C46.8 20 54 13.6 61.6 16C66.2 17.6 68.2 24 67.6 30.6Z" fill="var(--santa-red)" />
            <path className="tip" style={{ transformOrigin: '58px 17px' }} d="M61.4 15.9C54 11.6 43 13.6 38.4 22.6L41.6 25.4C44 21.4 48 20.2 51.4 21.6Z" fill="var(--santa-red)" />
            <circle className="tip" style={{ transformOrigin: '58px 17px' }} cx="39" cy="25" r="4.2" fill="var(--santa-beard)" />
            <rect x="44.6" y="27.6" width="25.4" height="6.4" rx="3.2" fill="var(--santa-beard)" />
            {/* the arm with the reins */}
            <g className="arm" style={{ transformOrigin: '55px 57px' }}>
              <path d="M52 53.4C58 52.4 62 55 66.6 58.6L74 60.8" fill="none" stroke="var(--santa-red)" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M70.6 55.4L68.8 65.6" stroke="var(--santa-beard)" strokeWidth="4.4" strokeLinecap="round" />
              <circle cx="76.6" cy="62" r="4.6" fill="var(--santa-sled-deep)" />
            </g>
          </g>
        </g>
        {/* the sleigh's side, in front */}
        <path d="M9 46C2 45.6 -.4 54 5.4 57.6C9 60 11 64 13 70C16.6 82 22 89 33 89H80C94 89 102.4 79.6 100.6 67.6C99.4 60.6 90.6 60.4 89.8 67C89.2 72 85.6 73.8 80 72.4C71.6 70.4 62 74.6 50 74.6C35 74.6 27.6 68 24 57.6C21.4 50 16.4 46.4 9 46Z" fill="var(--santa-sled)" />
        <path d="M13.6 71.6C17.4 82.6 22.4 89 33 89H80C90.6 89 98 83.6 100.2 75.6C94 81.4 86 82.4 76 82.4H38C26 82.4 19 78.4 13.6 71.6Z" fill="var(--santa-sled-deep)" />
        <path d="M9 46C16.4 46.4 21.4 50 24 57.6C27.6 68 35 74.6 50 74.6C62 74.6 71.6 70.4 80 72.4C85.6 73.8 89.2 72 89.8 67" fill="none" stroke="var(--santa-gold)" strokeWidth="2.8" strokeLinecap="round" />
        <path d="M45 79.6l1.5 3 3.3.5-2.4 2.3.6 3.3-3-1.6-3 1.6.6-3.3-2.4-2.3 3.3-.5z" fill="var(--santa-gold)" transform="translate(14 -3)" />
      </g>
    </svg>
  )
}
