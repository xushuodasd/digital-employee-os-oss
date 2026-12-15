import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { AppId } from './types';

type Phase = 'open' | 'close' | 'minimize' | 'restore';

type Pose = { transform: string; opacity: number };

type Options = {
  id: string;
  appId: AppId;
  minimized: boolean;
  enabled: boolean;
  animateEntrance: boolean;
  exiting: boolean;
  onExit?: (id: string) => void;
};

const timing: Record<Phase, KeyframeAnimationOptions> = {
  open: { duration: 172, easing: 'cubic-bezier(0.22, 0.8, 0.28, 1)' },
  close: { duration: 132, easing: 'cubic-bezier(0.48, 0, 0.82, 0.55)' },
  minimize: { duration: 242, easing: 'cubic-bezier(0.32, 0.56, 0.28, 1)' },
  restore: { duration: 265, easing: 'cubic-bezier(0.18, 0.85, 0.28, 1)' },
};

const rest: Pose = { transform: 'none', opacity: 1 };
const enter: Pose = { transform: 'translateY(9px) scale(0.978)', opacity: 0 };
const leave: Pose = { transform: 'translateY(7px) scale(0.982)', opacity: 0 };

function dockButton(frame: HTMLElement, appId: AppId) {
  return frame
    .closest('.system-workspace')
    ?.querySelector<HTMLElement>(`.system-taskbar .dock [data-system-app-menu="${appId}"]`);
}

function dockPose(frame: HTMLElement, target: HTMLElement | null | undefined): Pose {
  if (!target) return leave;
  const window = frame.getBoundingClientRect();
  const button = target.getBoundingClientRect();
  if (!window.width || !window.height || !button.width || !button.height) return leave;

  const x = button.left + button.width / 2 - (window.left + window.width / 2);
  const y = button.top + button.height / 2 - (window.top + window.height / 2);
  const scale = Math.min(0.17, button.width / window.width, button.height / window.height);
  return { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`, opacity: 0.06 };
}

function currentPose(surface: HTMLElement): Pose {
  const { transform, opacity } = getComputedStyle(surface);
  return { transform, opacity: Number.parseFloat(opacity) };
}

export function useSystemWindowMotion(
  frame: RefObject<HTMLDivElement | null>,
  { id, appId, minimized, enabled, animateEntrance, exiting, onExit }: Options,
) {
  const surface = useRef<HTMLDivElement>(null);
  const running = useRef<Animation | null>(null);
  const feedback = useRef<Animation | null>(null);
  const previousMinimized = useRef(minimized);
  const entered = useRef(false);
  const [settledHidden, setSettledHidden] = useState(minimized);
  const hidden = minimized && settledHidden;

  const cancel = useCallback(() => {
    running.current?.cancel();
    running.current = null;
    feedback.current?.cancel();
    feedback.current = null;
  }, []);

  useLayoutEffect(() => cancel, [cancel]);

  useLayoutEffect(() => {
    const element = surface.current;
    const host = frame.current;
    const changed = previousMinimized.current !== minimized;
    previousMinimized.current = minimized;

    if (!enabled || !element?.animate || !host) {
      cancel();
      entered.current = true;
      setSettledHidden(minimized);
      if (exiting) onExit?.(id);
      return;
    }

    const phase: Phase | null = exiting
      ? 'close'
      : changed
        ? minimized
          ? 'minimize'
          : 'restore'
        : animateEntrance && !entered.current && !minimized
          ? 'open'
          : null;
    if (!phase) return;

    // Read the displayed frame before canceling the prior Web Animation, so reversal has no jump.
    const interrupted = running.current ? currentPose(element) : null;
    cancel();
    if (!minimized) setSettledHidden(false);
    if (phase !== 'open') entered.current = true;

    const usesDock = phase === 'minimize' || phase === 'restore';
    const target = usesDock ? dockButton(host, appId) : undefined;
    const taskbar = dockPose(host, target);
    const from = interrupted ?? (phase === 'restore' ? taskbar : phase === 'open' ? enter : rest);
    const to = phase === 'minimize' ? taskbar : phase === 'close' ? leave : rest;

    const animation = element.animate(
      {
        transform: [from.transform, to.transform],
        opacity:
          phase === 'minimize'
            ? [from.opacity, Math.min(from.opacity, 0.68), to.opacity]
            : [from.opacity, to.opacity],
      },
      { ...timing[phase], fill: 'both' },
    );
    animation.id = 'system-window-' + phase;
    running.current = animation;

    feedback.current =
      target
        ?.querySelector<HTMLElement>('.dock-run')
        ?.animate(
          [{ transform: 'scaleX(1)' }, { transform: 'scaleX(1.55)' }, { transform: 'scaleX(1)' }],
          { duration: 145, delay: phase === 'minimize' ? 166 : 0, easing: 'ease-out' },
        ) ?? null;

    animation.onfinish = () => {
      if (running.current !== animation) return;
      entered.current = true;
      if (phase === 'close') {
        onExit?.(id);
      } else if (phase === 'minimize') {
        setSettledHidden(true);
      } else {
        running.current = null;
        animation.cancel();
      }
    };
  }, [animateEntrance, appId, cancel, enabled, exiting, frame, id, minimized, onExit]);

  useLayoutEffect(() => {
    if (hidden && running.current) {
      running.current.cancel();
      running.current = null;
    }
  }, [hidden]);

  function settleForGesture() {
    entered.current = true;
    cancel();
  }

  return { surface, hidden, settleForGesture };
}
