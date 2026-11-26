/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Noto Sans TC"', 'system-ui', 'sans-serif'],
      },
      keyframes: {
        pop: { '0%': { transform: 'scale(.6)', opacity: '0' }, '100%': { transform: 'scale(1)', opacity: '1' } },
        pulseRing: { '0%': { boxShadow: '0 0 0 0 rgba(255,255,255,.5)' }, '100%': { boxShadow: '0 0 0 28px rgba(255,255,255,0)' } },
      },
      animation: {
        pop: 'pop .35s cubic-bezier(.2,1.4,.4,1) both',
        pulseRing: 'pulseRing 1.2s ease-out infinite',
      },
    },
  },
  plugins: [],
}
