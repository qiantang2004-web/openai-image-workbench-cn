'use client';

import { useEffect } from 'react';

/** Some mobile browsers resize only the visual viewport while a keyboard is open. */
export function useKeyboardViewport() {
    useEffect(() => {
        const viewport = window.visualViewport;
        if (!viewport) return;
        const root = document.documentElement;
        let frame = 0;

        const reset = () => {
            root.style.removeProperty('--visible-height');
            root.style.removeProperty('--visible-top');
            delete root.dataset.keyboard;
        };
        const measure = () => {
            frame = 0;
            // Keep pinch zoom and the ordinary address-bar resize under browser control.
            if (viewport.scale !== 1 || window.innerHeight - viewport.height < 96) {
                if (root.dataset.keyboard) reset();
                return;
            }
            root.style.setProperty('--visible-height', `${viewport.height}px`);
            root.style.setProperty('--visible-top', `${viewport.offsetTop}px`);
            root.dataset.keyboard = viewport.height < 460 ? 'compact' : 'open';
            const active = document.activeElement;
            if (active instanceof HTMLElement && active.matches('input,textarea'))
                active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        };
        const schedule = () => {
            if (!frame) frame = requestAnimationFrame(measure);
        };
        viewport.addEventListener('resize', schedule);
        viewport.addEventListener('scroll', schedule);
        document.addEventListener('focusin', schedule);
        return () => {
            viewport.removeEventListener('resize', schedule);
            viewport.removeEventListener('scroll', schedule);
            document.removeEventListener('focusin', schedule);
            cancelAnimationFrame(frame);
            reset();
        };
    }, []);
}
