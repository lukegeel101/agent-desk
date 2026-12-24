'use client';

import { motion, useReducedMotion } from 'motion/react';

// The bar of Watermelon's labeled-progress-indicator: how much of its time limit a running reply has used. The agent's
// own sentences take the place of its label.
export const TimeBar = ({ progress, warn = false }: { progress: number; warn?: boolean }) => {
  const still = useReducedMotion();
  const width = `${Math.max(2, Math.min(100, progress * 100)).toFixed(1)}%`;

  return (
    <div className="h-1 w-full overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-zinc-900" aria-hidden="true">
      <motion.div
        initial={false}
        animate={{ width }}
        transition={{ duration: 1, ease: 'easeOut' }}
        className={`relative h-full overflow-hidden rounded-full ${warn ? 'bg-amber-500' : 'bg-[#016FFE] dark:bg-blue-600'}`}
      >
        {!still && (
          <motion.div
            initial={{ x: '-100%' }}
            animate={{ x: '200%' }}
            transition={{ duration: 2, repeat: Infinity, ease: 'linear' }}
            className="absolute inset-y-0 w-full bg-linear-to-r from-zinc-900/10 via-sky-300 to-zinc-900/10"
          />
        )}
      </motion.div>
    </div>
  );
};
