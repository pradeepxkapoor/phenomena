import { serve } from './lib.mjs'; const s = await serve(+(process.env.PORT || 5173)); console.log(`PHENOMENA gallery: http://localhost:${s.port}/gallery/`);
