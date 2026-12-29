// A small paper glider over the peaks from the inspiration shelf.
function Pine({ x, y, height }: { x: number; y: number; height: number }) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${height / 32})`}
      d="M0-32 -3-22 -1-23 -5-16 -2-17 -7-9 -3-11 -9-3 -1-5 -1 0H1V-5L8-3 4-9 7-8 2-17 5-15 1-23 3-22Z"
    />
  );
}

export function Flight() {
  return (
    <svg aria-hidden="true" viewBox="0 0 340 126" fill="currentColor" className="garden-flight">
      <g opacity=".16">
        <path d="M8 97 49 85 61 79 68 80 89 66 102 70 118 61 144 78 157 74 191 90 216 94 184 100 72 102Z" />
        <path d="M152 99 193 82 203 84 227 71 238 74 259 60 263 62 267 59 277 70 282 69 298 83 329 97Z" />
      </g>
      <path fill="var(--bg)" d="m75 97 49-22 12-2 24-18 8 4 6-4 18 15 19 9 46 24H75Z" />
      <path
        opacity=".58"
        d="m24 106 56-14 12 1 32-18 11-3 25-18 8 4 6-4 18 15 20 10 54 25-40-3-40-16 15 9-25-12 15 4-12-8-8-2-4-6-9-5 8 1-6-10-10 14-10 4 8-7-12 7-8 2-8 12 9-5-6 7-14 3-21 8Z"
      />
      <path
        opacity=".64"
        d="m174 56 2 7 9 9 8 1 13 7-15-5-8-1-12-15Zm-13 13 8 5 4 6-5-1ZM87 67 68 81l13-6Zm180-6-4 9-7 6 9-4 6 2-4-5Z"
      />
      <path fill="var(--bg)" d="M40 104Q78 94 118 95L149 84 157 82 177 90 205 93 264 110H40Z" />
      <path
        opacity=".38"
        d="M16 107Q46 106 76 98L119 94 144 85 157 81 175 89 192 91 228 102Q138 97 79 111Z"
      />
      <path fill="var(--bg)" d="M18 108Q65 94 110 104T179 102Q241 80 319 105L288 121H42Z" />
      <g opacity=".7">
        <Pine x={88} y={104} height={15} />
        <Pine x={99} y={105} height={22} />
        <Pine x={109} y={106} height={12} />
        <Pine x={222} y={99} height={14} />
        <Pine x={230} y={98} height={22} />
        <Pine x={238} y={98} height={12} />
        <path d="M26 108Q70 92 130 106Q98 103 85 107ZM140 111Q242 77 313 104Q244 92 223 103Z" />
      </g>
      <g fill="none" stroke="currentColor" strokeLinecap="round">
        <path
          opacity=".55"
          d="m26 110 18-1m57 1q30-3 77 2t70-2m-46-4 20-2m-83 12 22 1m17 1h20m-67-5 12-1m88-5 24-2m54 1 16 1"
        />
        <path
          strokeWidth="1.3"
          d="M114 40q6-1 8 3 2-5 8-6m-34 9q4 0 5 2 1-3 5-3m27-15q4 0 5 2 1-3 5-3"
        />
        <path
          strokeDasharray="3 4"
          opacity=".8"
          d="M37 83C64 75 94 36 66 32 41 28 59 69 111 60S157 34 188 28"
        />
      </g>
      <g>
        <Pine x={49} y={110} height={16} />
        <Pine x={61} y={111} height={31} />
        <Pine x={74} y={112} height={43} />
        <Pine x={84} y={111} height={20} />
        <Pine x={254} y={105} height={25} />
        <Pine x={266} y={105} height={37} />
        <Pine x={279} y={106} height={21} />
        <Pine x={288} y={106} height={13} />
        <path d="M25 112Q64 103 111 113L84 112 75 115ZM224 109Q264 96 317 109L282 107 275 109Z" />
      </g>
      <g fill="var(--accent)">
        <path d="M193 19 258 3 214 28Z" />
        <path d="m216 31 42-28-20 39Z" />
        <path d="M214 28 258 3 216 31 214 42Z" fill="currentColor" />
        <path d="m214 42 11-7-9-4Z" opacity=".72" />
      </g>
    </svg>
  );
}
