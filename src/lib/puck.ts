/** Heading-up bike puck, shared by MapLibre and the non-WebGL map. */
export function bikePuckMarkup(size = 72) {
  return `<svg viewBox="0 0 72 72" width="${size}" height="${size}" aria-hidden="true">
    <defs><radialGradient id="bike-glow"><stop stop-color="#167dff" stop-opacity=".55"/><stop offset="1" stop-color="#167dff" stop-opacity="0"/></radialGradient></defs>
    <circle cx="36" cy="36" r="35" fill="url(#bike-glow)"/>
    <circle cx="36" cy="36" r="29" fill="none" stroke="#39b9ff" stroke-width="1.5" opacity=".85"/>
    <path d="M36 5 45 19 36 16 27 19Z" fill="#fff" stroke="#1687ff" stroke-width="2" stroke-linejoin="round"/>
    <ellipse cx="36" cy="24" rx="4.5" ry="7" fill="#0a1728" stroke="#a6e7ff" stroke-width="2"/>
    <ellipse cx="36" cy="55" rx="5" ry="8" fill="#081222" stroke="#a6e7ff" stroke-width="2"/>
    <path d="M25 33h22M28 34l-5 8m21-8 5 8M36 29v20" fill="none" stroke="#e8f7ff" stroke-width="3.5" stroke-linecap="round"/>
    <path d="M30 34q6-6 12 0l3 10-9 8-9-8Z" fill="#0869de" stroke="#fff" stroke-width="1.5"/>
    <circle cx="36" cy="32" r="6.5" fill="#061428" stroke="#b8efff" stroke-width="2"/>
    <path d="M32 31q4-4 8 0" fill="none" stroke="#64c9ff" stroke-width="1.5"/>
  </svg>`;
}