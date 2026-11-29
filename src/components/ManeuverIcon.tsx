type Shape = "straight" | "slight" | "turn" | "sharp" | "uturn" | "roundabout" | "arrive" | "merge";

/** Valhalla maneuver type → drawable shape (+ mirrored for left-hand variants). */
function shapeFor(type: number): { shape: Shape; flip: boolean } {
  switch (type) {
    case 4:
    case 5:
    case 6:
      return { shape: "arrive", flip: false };
    case 9: // slight right
    case 18: // ramp right
    case 20: // exit right
    case 23: // stay right
      return { shape: "slight", flip: false };
    case 16: // slight left
    case 19: // ramp left
    case 21: // exit left
    case 24: // stay left
      return { shape: "slight", flip: true };
    case 10:
      return { shape: "turn", flip: false };
    case 15:
      return { shape: "turn", flip: true };
    case 11:
      return { shape: "sharp", flip: false };
    case 14:
      return { shape: "sharp", flip: true };
    case 12:
      return { shape: "uturn", flip: false };
    case 13:
      return { shape: "uturn", flip: true };
    case 26:
    case 27:
      return { shape: "roundabout", flip: false };
    case 25:
    case 37:
      return { shape: "merge", flip: false };
    case 38:
      return { shape: "merge", flip: true };
    default:
      return { shape: "straight", flip: false };
  }
}

const PATHS: Record<Shape, string[]> = {
  straight: ["M12 21V4", "M5.5 10.5 12 4l6.5 6.5"],
  slight: ["M8 21v-6.2c0-1 .4-2 1.1-2.7L17 5", "M10.5 5H17v6.5"],
  turn: ["M7 21v-8a4 4 0 0 1 4-4h8", "M14.5 4.5 19 9l-4.5 4.5"],
  sharp: ["M7 21V7.5L17 16", "M17 9.5V16h-6.5"],
  uturn: ["M6 21V9.5a5 5 0 0 1 10 0V17", "M11.5 13 16 17.5 20.5 13"],
  roundabout: ["M12 21v-6.6", "M12 14.4a4.2 4.2 0 1 1 0-8.4 4.2 4.2 0 0 1 0 8.4z", "M15.4 6.6 19 3", "M14.8 3H19v4.2"],
  arrive: ["M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21z", "M12 12.7a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z"],
  merge: ["M12 21V4", "M5.5 10.5 12 4l6.5 6.5", "M5 21c0-5 7-4.5 7-9"],
};

export default function ManeuverIcon({ type, size = 32, strokeWidth = 2.6 }: { type: number; size?: number; strokeWidth?: number }) {
  const { shape, flip } = shapeFor(type);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={flip ? { transform: "scaleX(-1)" } : undefined}
      aria-hidden="true"
    >
      {PATHS[shape].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
