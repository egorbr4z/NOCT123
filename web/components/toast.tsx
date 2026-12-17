'use client';

import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Button } from './ui';

export function Toast({ message, dismiss }: { message: string | null, dismiss: () => void }) {
  const reduced = useReducedMotion();
  return (
    <div className="ui-toast-viewport" aria-live="polite" aria-atomic="true">
      <AnimatePresence>
        {message && (
          <motion.div
            className="noct-card ui-toast"
            initial={{ opacity: 0, y: reduced ? 0 : 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: reduced ? 0 : 12, transition: { duration: 0.15 } }}
            transition={reduced ? { duration: 0.15 } : { type: 'spring', stiffness: 300, damping: 30 }}
            drag={reduced ? false : 'x'}
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.45}
            onDragEnd={(_, info) => { if (Math.abs(info.offset.x) >= 48) dismiss(); }}
          >
            <span>{message}</span>
            <Button variant="secondary" onClick={dismiss}>Закрыть</Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
