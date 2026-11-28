import type { Transition } from "framer-motion";

/**
 * Material Design 3 Motion System Tokens
 * - Emphasized curves anchor major spatial transitions & container morphs.
 * - Expressive spring preserves physical ticket/pass tactility without erratic overshoot.
 * - Effects transition stays crisp and unobtrusive for feedback states.
 */
export const M3_EASING = {
  emphasizedDecelerate: [0.05, 0.7, 0.1, 1.0] as const,
  emphasizedAccelerate: [0.3, 0.0, 0.8, 0.15] as const,
  standard: [0.2, 0.0, 0.0, 1.0] as const,
};

export const M3_TRANSITION: Record<"emphasized" | "spatial" | "effects" | "expressive", Transition> = {
  emphasized: {
    duration: 0.45,
    ease: M3_EASING.emphasizedDecelerate,
  },
  spatial: {
    type: "spring",
    stiffness: 320,
    damping: 30,
    mass: 0.9,
  },
  expressive: {
    type: "spring",
    stiffness: 380,
    damping: 26,
    mass: 0.85,
  },
  effects: {
    duration: 0.2,
    ease: M3_EASING.standard,
  },
};

export const listContainerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.055,
      delayChildren: 0.03,
    },
  },
};

export const listItemVariants = {
  hidden: { opacity: 0, y: 12, scale: 0.985 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: M3_TRANSITION.emphasized,
  },
};
