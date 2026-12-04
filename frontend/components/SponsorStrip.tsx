import { Box, Stack } from '@mui/material';
import { useFeatureFlags } from '../hooks/useFeatureFlags';
import { SPONSORS } from '../data/sponsors';

export default function SponsorStrip({ position }: { position: 'top' | 'bottom' }) {
    const { isEnabled } = useFeatureFlags();
    const active = SPONSORS.filter(s => s.position === position && isEnabled(s.flag));
    if (active.length === 0) return null;

    return (
        <Box data-sponsor-strip sx={{ borderTop: position === 'bottom' ? 1 : 0, borderBottom: position === 'top' ? 1 : 0, borderColor: 'divider', bgcolor: 'background.paper', py: 1 }}>
            <Stack direction="row" justifyContent="center" alignItems="center" spacing={4} useFlexGap flexWrap="wrap">
                {active.map(s => (
                    <a key={s.flag} href={s.href} target="_blank" rel="noopener noreferrer">
                        <Box
                            component="img"
                            src={s.img}
                            alt={s.name}
                            // maxWidth caps a wordmark-style logo that'd otherwise render wider than
                            // the viewport (#2040) — flexWrap on the parent Stack only breaks between
                            // items, not within one, so without this an oversized logo got silently
                            // truncated at the viewport edge by Layout.tsx's overflowX:hidden safety
                            // net instead of shrinking to fit.
                            sx={{ height: 36, maxWidth: '100%', objectFit: 'contain', display: 'block', opacity: 0.85, '&:hover': { opacity: 1 } }}
                        />
                    </a>
                ))}
            </Stack>
        </Box>
    );
}
