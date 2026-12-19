/* The crew's tools. Every drawing puts its working tip at 0,0 so the engine
   can aim it without knowing anything about the shape. */
(() => {
  const K = '#12302a', P = '#f9fbf8', R = '#e5432d', Y = '#ffc629', B = '#3b78ee', S = '#b5c1bd', W = '#d99c5c';
  const g = (s) => `<svg><g stroke="${K}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round">${s}</g></svg>`;

  window.TOOLS = {
    drill: { name: 'Fitter', color: R, tag: [52, -46], svg: g(`
      <g class="bit"><path fill="${S}" d="M0 0l5-3h24v6H5z"/><path fill="none" stroke-width="1.5" d="M10-3l4 6M17-3l4 6M24-3l4 6"/></g>
      <path fill="${S}" d="M28-6l13-5h9v22h-9L28 6z"/>
      <path fill="${K}" d="M80 12h26l7 48H88z"/>
      <path fill="${R}" d="M50-15h58c9 0 13 6 13 14s-4 15-13 15H50z"/>
      <path fill="none" stroke="${P}" d="M96-7h14M96 0h14M96 7h14"/>
      <path fill="${P}" d="M60-6h22v11H60z"/>
      <path fill="${Y}" d="M80 18l-7 4 3 10 7-2z"/>
      <path fill="${R}" d="M80 58h40v17H80z"/><path fill="none" d="M80 65h40"/>`) },

    level: { name: 'Level', color: Y, tag: [-30, -50], svg: g(`
      <rect x="-80" y="-26" width="160" height="26" rx="3" fill="${Y}"/>
      <path fill="${K}" d="M-80-26h9v26h-9zM71-26h9v26h-9z"/>
      <rect x="-25" y="-21" width="50" height="16" rx="8" fill="#c8f08a"/>
      <ellipse class="bubble" cx="0" cy="-13" rx="8" ry="5" fill="${P}" stroke-width="1.5"/>
      <path fill="none" stroke-width="1.5" d="M-11-21v16M11-21v16"/>
      <circle cx="-48" cy="-13" r="6" fill="${P}"/><circle cx="48" cy="-13" r="6" fill="${P}"/>`) },

    tape: { name: 'Surveyor', color: Y, tag: [4, -72], svg: g(`
      <path fill="${B}" d="M0 5v-35c0-9 6-16 16-16h18c12 0 18 8 18 18V5z"/>
      <circle cx="27" cy="-20" r="13" fill="${Y}"/><circle cx="27" cy="-20" r="4" fill="${K}"/>
      <path fill="${K}" d="M8-46h16v-6H8z"/>`) },

    pencil: { name: 'Writer', color: W, tag: [40, -34], svg: g(`
      <path fill="${K}" d="M0 0l3-9 6 6z"/><path fill="${W}" d="M3-9l8-13 12 12L9-3z"/>
      <path fill="${Y}" d="M11-22l47-47 12 12-47 47z"/><path fill="none" stroke-width="1.5" d="M17-16l47-47"/>
      <path fill="${S}" d="M58-69l6-6 12 12-6 6z"/><path fill="${R}" d="M64-75l5-5c3-3 15 9 12 12l-5 5z"/>`) },

    /* struck face is the origin; swings about the end of the handle */
    hammer: { name: 'Joiner', color: W, tag: [66, 14], svg: g(`
      <path fill="${W}" d="M12-24h88c5 0 5 11 0 11H12z"/><path fill="${R}" d="M66-25h34c6 0 6 13 0 13H66z"/>
      <path fill="${S}" d="M-9 0v-9l4-5v-16c0-12 8-20 20-25-3 8-2 15-2 22v19l4 5v9z"/>`) },

    torch: { name: 'Welder', color: B, tag: [58, 26], svg: g(`
      <path class="flame" stroke="none" fill="#7ec8ff" d="M0 0l12 3-3 8z"/>
      <path fill="${S}" d="M7 10l5-6 24 18-7 9z"/>
      <path fill="${B}" d="M28 30l9-12 46 34c8 6-1 19-9 13z"/><path fill="${Y}" d="M48 33l6-8 9 7-6 8z"/>
      <path fill="none" stroke-width="5" d="M80 60c26 14 28 40 60 44"/>`) },

    /* origin is the middle of the roller; --w sets its length */
    roller: { name: 'Painter', color: R, tag: [34, 62], svg: g(`
      <path fill="none" stroke-width="4" d="M0 0M44 0h12v26H0v22"/>
      <path fill="${R}" d="M-7 46H7l3 50c0 7-20 7-20 0z"/>
      <rect class="sleeve" x="-44" y="-13" width="88" height="26" rx="7" fill="${P}"/>`) },

    hook: { name: 'Rigger', color: S, tag: [20, -40], svg: g(`
      <path fill="${Y}" d="M-13-44h26v22h-26z"/><path fill="none" stroke-width="2" d="M-13-33h26"/>
      <path fill="none" stroke="${K}" stroke-width="9" d="M0-20v8a9 9 0 1 1-10 9"/>
      <path fill="none" stroke="${S}" stroke-width="4.5" d="M0-20v8a9 9 0 1 1-10 9"/>`) },

    broom: { name: 'Joiner', color: W, tag: [30, -70], svg: g(`
      <path fill="${W}" d="M-3-34L42-150l8 3L6-32z"/>
      <path fill="${R}" d="M-16-36l34 10-3 11-38-12z"/>
      <path fill="${Y}" d="M-23-27l38 12L8 4l-44-8z"/><path fill="none" stroke-width="1.5" d="M-14-23l-9 22M-4-20l-9 22M6-17L-1 4"/>`) },
  };

  window.PLUG = `<svg viewBox="0 0 92 44" aria-hidden="true"><g stroke="${K}" stroke-width="2.5" stroke-linejoin="round">
    <path fill="${S}" d="M0 13h12v5H0zM0 26h12v5H0z"/><path fill="${R}" d="M10 8h18l10 8v12l-10 8H10z"/>
    <path fill="none" stroke-width="5" stroke-linecap="round" d="M38 22c20 0 16 14 34 14s14-6 22-6"/></g></svg>`;
})();
