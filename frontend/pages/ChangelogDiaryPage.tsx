import { useMemo, useState } from 'react';
import {
    Chip,
    Container,
    Divider,
    Paper,
    Stack,
    TextField,
    Typography,
    type PaletteMode,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import Layout from '../components/Layout';
import { usePageTitle } from '../hooks/usePageTitle';
import { filterChangelogVersions, getAllChangelogTags } from '../utils/changelogDiary';

interface ChangelogDiaryPageProps {
    mode: PaletteMode;
    onToggleMode: () => void;
}

/**
 * Private development diary.
 *
 * Unlisted: no nav or footer link, excluded from the sitemap, disallowed in
 * robots.txt and served `noindex` to crawlers by api/og.ts.
 *
 * Entries come from `about.changelog` in the i18n files, which is already
 * written in both languages. That content used to render on the About page
 * before the milestone timeline replaced it, and has been unused since — this
 * page brings it back rather than duplicating it.
 */

/**
 * Newest first. Keys must exist under `about.changelog` in both locales, and
 * are the version number itself — `v1_1_0` renders as v1.1.0.
 *
 * Numbering follows the GitHub releases. Versions below 1.0.0 are retrospective
 * labels for work that predates tagged releases, so they are numbered in order
 * rather than matched to a tag; only 1.0.0 and later have a release to link to.
 */
const VERSIONS = [
    'v1_19_5', 'v1_19_4', 'v1_19_3', 'v1_19_2', 'v1_19_1', 'v1_19_0', 'v1_18_2', 'v1_18_1', 'v1_18_0', 'v1_17_10', 'v1_17_9', 'v1_17_8', 'v1_17_7', 'v1_17_6', 'v1_17_5', 'v1_17_4', 'v1_17_3', 'v1_17_2', 'v1_17_1', 'v1_17_0', 'v1_16_3', 'v1_16_2', 'v1_16_1', 'v1_16_0', 'v1_15_5', 'v1_15_4', 'v1_15_3', 'v1_15_2', 'v1_15_1', 'v1_15_0', 'v1_14_1', 'v1_14_0', 'v1_13_0', 'v1_12_0', 'v1_11_0', 'v1_10_0', 'v1_9_0', 'v1_8_0', 'v1_7_0', 'v1_6_0', 'v1_5_0', 'v1_4_0', 'v1_3_0', 'v1_2_0', 'v1_1_1', 'v1_1_0', 'v1_0_0',
    'v0_15_0', 'v0_14_0', 'v0_13_0', 'v0_12_0', 'v0_11_0', 'v0_10_0', 'v0_9_0',
    'v0_8_0', 'v0_7_0', 'v0_6_0', 'v0_5_0', 'v0_4_0', 'v0_3_0', 'v0_2_0', 'v0_1_0',
    'v0_0_0',
];

/**
 * Release dates, where known. Only the go-live and later were recorded;
 * earlier entries are shown without a date rather than with an invented one.
 * Add entries here as they are established.
 */
const RELEASE_DATES: Record<string, string> = {
    v1_19_5: '2026-12-23',
    v1_19_4: '2026-12-12',
    v1_19_3: '2026-12-04',
    v1_19_2: '2026-12-02',
    v1_19_1: '2026-12-01',
    v1_19_0: '2026-11-30',
    v1_18_2: '2026-11-23',
    v1_18_1: '2026-11-22',
    v1_18_0: '2026-11-15',
    v1_17_10: '2026-11-08',
    v1_17_9: '2026-11-06',
    v1_17_8: '2026-11-03',
    v1_17_7: '2026-11-01',
    v1_17_6: '2026-10-31',
    v1_17_5: '2026-10-31',
    v1_17_4: '2026-10-29',
    v1_17_3: '2026-10-27',
    v1_17_2: '2026-10-27',
    v1_17_1: '2026-10-22',
    v1_17_0: '2026-10-19',
    v1_16_3: '2026-10-16',
    v1_16_2: '2026-10-12',
    v1_16_1: '2026-10-11',
    v1_16_0: '2026-10-11',
    v1_15_5: '2026-10-08',
    v1_15_4: '2026-10-08',
    v1_15_3: '2026-10-04',
    v1_15_2: '2026-10-04',
    v1_15_1: '2026-10-04',
    v1_15_0: '2026-10-03',
    v1_14_1: '2026-09-25',
    v1_14_0: '2026-09-25',
    v1_13_0: '2026-09-25',
    v1_12_0: '2026-09-24',
    v1_11_0: '2026-09-24',
    v1_10_0: '2026-09-18',
    v1_9_0: '2026-09-18',
    v1_8_0: '2026-09-18',
    v1_7_0: '2026-09-17',
    v1_6_0: '2026-09-12',
    v1_5_0: '2026-09-06',
    v1_4_0: '2026-08-31',
    v1_3_0: '2026-08-30',
    v1_2_0: '2026-08-25',
    v1_1_1: '2026-08-25',
    v1_1_0: '2026-08-25',
    v1_0_0: '2026-08-22',
};

/**
 * Entries with a matching GitHub release, whose version chip links to it.
 * The pre-1.0.0 numbers are retrospective and have no release behind them, so
 * linking them would 404.
 */
const GITHUB_RELEASES = new Set(['v1_19_5', 'v1_19_4', 'v1_19_3', 'v1_19_2', 'v1_19_1', 'v1_19_0', 'v1_18_2', 'v1_18_1', 'v1_18_0', 'v1_17_10', 'v1_17_9', 'v1_17_8', 'v1_17_7', 'v1_17_6', 'v1_17_5', 'v1_17_4', 'v1_17_3', 'v1_17_2', 'v1_17_1', 'v1_17_0', 'v1_16_3', 'v1_16_2', 'v1_16_1', 'v1_16_0', 'v1_15_5', 'v1_15_4', 'v1_15_3', 'v1_15_2', 'v1_15_1', 'v1_15_0', 'v1_14_1', 'v1_14_0', 'v1_13_0', 'v1_12_0', 'v1_11_0', 'v1_10_0', 'v1_9_0', 'v1_8_0', 'v1_7_0', 'v1_6_0', 'v1_5_0', 'v1_4_0', 'v1_3_0', 'v1_2_0', 'v1_1_1', 'v1_1_0', 'v1_0_0']);

/**
 * Tags per version, for filtering. Values are keys into
 * `about.changelogDiary.tags` in the i18n files, not display labels — a new
 * tag needs an entry there in both locales as well as here. Only versions
 * worth surfacing this way are listed here — most historical entries have
 * none, and that's fine: the tag row is simply omitted for them.
 */
const TAGS: Partial<Record<string, string[]>> = {
    v1_19_5: ['frontend'],
    v1_19_4: ['frontend', 'admin', 'events'],
    v1_19_3: ['frontend', 'locations', 'events', 'trails'],
    v1_19_2: ['admin', 'frontend', 'events', 'races'],
    v1_19_1: ['frontend', 'advent', 'events', 'trails'],
    v1_19_0: ['frontend', 'admin', 'advent', 'events', 'races', 'trails'],
    v1_18_2: ['frontend', 'events', 'editions', 'races'],
    v1_18_1: ['admin', 'frontend', 'events', 'trails', 'locations'],
    v1_18_0: ['admin', 'frontend', 'locations'],
    v1_17_10: ['admin', 'frontend', 'races'],
    v1_17_9: ['admin', 'frontend', 'events', 'races'],
    v1_17_8: ['admin', 'events', 'editions', 'races', 'trails'],
    v1_17_7: ['admin', 'events', 'editions'],
    v1_17_6: ['frontend', 'events', 'races'],
    v1_17_5: ['admin', 'frontend', 'events', 'races', 'trails'],
    v1_17_4: ['admin', 'frontend', 'editions', 'races', 'trails'],
    v1_17_3: ['admin', 'events', 'races', 'trails'],
    v1_17_2: ['admin', 'frontend', 'events', 'editions', 'races', 'trails'],
    v1_17_1: ['frontend', 'events'],
    v1_17_0: ['admin', 'frontend', 'events', 'races'],
    v1_16_3: ['admin', 'frontend', 'races'],
    v1_16_2: ['frontend', 'events', 'races', 'trails'],
    v1_16_1: ['frontend', 'races', 'trails'],
    v1_16_0: ['admin', 'frontend', 'events', 'editions', 'races', 'trails'],
    v1_15_5: ['frontend', 'races'],
    v1_15_4: ['frontend', 'races'],
    v1_15_3: ['frontend'],
    v1_15_2: ['frontend'],
    v1_15_1: ['frontend'],
    v1_15_0: ['admin', 'frontend', 'trails'],
    v1_14_1: ['admin', 'events', 'editions'],
    v1_14_0: ['admin', 'frontend', 'events', 'editions'],
    v1_13_0: ['admin', 'frontend', 'events', 'editions'],
    v1_12_0: ['frontend', 'events'],
    v1_11_0: ['admin', 'frontend', 'events', 'editions', 'races'],
    v1_10_0: ['admin', 'frontend', 'events', 'editions', 'races'],
    v1_9_0: ['frontend'],
    v1_8_0: ['admin', 'events', 'editions'],
    v1_7_0: ['admin', 'frontend', 'events', 'historyPage'],
    v1_6_0: ['admin', 'frontend', 'editions', 'photographers', 'historyPage'],
};

const RELEASES_URL = 'https://github.com/svanur/utanvega/releases/tag';

/**
 * The original hlaupadagskra.is — a different site that shares only the name,
 * so it sits at 0.0.0 outside the sequence rather than as its first version.
 */
const PREDECESSOR_VERSION = 'v0_0_0';

/**
 * The release that went to production. A single marker on an ordered list, not
 * a category: everything above it shipped after launch, everything below it is
 * pre-launch development. Later releases get no badge of their own — one per
 * release would be noise, since post-launch is the normal case.
 */
const GO_LIVE_VERSION = 'v1_0_0';

function formatVersion(key: string) {
    // Every underscore, not just the first — keys are now v1_1_1, not just v2_6.
    return key.replace(/_/g, '.');
}

function formatDate(iso: string, language: string) {
    return new Date(`${iso}T00:00:00`).toLocaleDateString(
        language === 'is' ? 'is-IS' : 'en-GB',
        { day: 'numeric', month: 'long', year: 'numeric' },
    );
}

export default function ChangelogDiaryPage({ mode, onToggleMode }: ChangelogDiaryPageProps) {
    const { t, i18n } = useTranslation();
    usePageTitle(t('about.changelogDiary.heading'));

    const [activeTags, setActiveTags] = useState<string[]>([]);
    const [searchText, setSearchText] = useState('');

    // Derived from the values actually present in TAGS, not a second hardcoded
    // list — a new tag on a future version becomes filterable on its own.
    const allTags = useMemo(() => getAllChangelogTags(TAGS), []);

    function toggleTag(tag: string) {
        setActiveTags(current =>
            current.includes(tag) ? current.filter(activeTag => activeTag !== tag) : [...current, tag],
        );
    }

    const filteredVersions = useMemo(
        () => filterChangelogVersions(VERSIONS, TAGS, activeTags, searchText, key => ({
            title: t(`about.changelog.${key}.title`),
            description: t(`about.changelog.${key}.description`),
        })),
        [activeTags, searchText, t],
    );

    return (
        <Layout mode={mode} onToggleMode={onToggleMode} breadcrumb={[{ label: t('about.changelogDiary.heading') }]}>
            <Container maxWidth="md" sx={{ py: 3 }}>
                <Stack spacing={1} sx={{ mb: 4 }}>
                    <Typography variant="h4" component="h1" fontWeight="bold">
                        {t('about.changelogDiary.heading')}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                        {t('about.changelogDiary.subtitle')}
                    </Typography>
                </Stack>

                <Stack spacing={2} sx={{ mb: 3 }}>
                    <TextField
                        size="small"
                        fullWidth
                        label={t('about.changelogDiary.searchLabel')}
                        placeholder={t('about.changelogDiary.searchPlaceholder')}
                        InputLabelProps={{ shrink: true }}
                        value={searchText}
                        onChange={e => setSearchText(e.target.value)}
                    />
                    {allTags.length > 0 && (
                        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                            {allTags.map(tag => (
                                <Chip
                                    key={tag}
                                    label={t(`about.changelogDiary.tags.${tag}`)}
                                    size="small"
                                    clickable
                                    onClick={() => toggleTag(tag)}
                                    color={activeTags.includes(tag) ? 'primary' : 'default'}
                                    variant={activeTags.includes(tag) ? 'filled' : 'outlined'}
                                    sx={{ minHeight: 44 }}
                                />
                            ))}
                        </Stack>
                    )}
                </Stack>

                {filteredVersions.length === 0 ? (
                    <Typography variant="body2" color="text.secondary">
                        {t('about.changelogDiary.noResults')}
                    </Typography>
                ) : (
                    <Stack spacing={2.5}>
                        {filteredVersions.map(key => {
                            const date = RELEASE_DATES[key];
                            const isGoLive = key === GO_LIVE_VERSION;
                            const version = formatVersion(key);
                            const releaseUrl = GITHUB_RELEASES.has(key)
                                ? `${RELEASES_URL}/${version}`
                                : null;
                            const isPredecessor = key === PREDECESSOR_VERSION;
                            const tags = TAGS[key];
                            return (
                                <Paper key={key} elevation={2} sx={{ p: { xs: 2, sm: 3 } }}>
                                    <Stack
                                        direction="row"
                                        alignItems="center"
                                        spacing={1.5}
                                        flexWrap="wrap"
                                        useFlexGap
                                    >
                                        <Chip
                                            label={version}
                                            color={isPredecessor ? 'default' : 'primary'}
                                            size="small"
                                            sx={{ fontWeight: 700 }}
                                            {...(releaseUrl
                                                ? {
                                                    component: 'a',
                                                    href: releaseUrl,
                                                    target: '_blank',
                                                    rel: 'noopener noreferrer',
                                                    clickable: true,
                                                }
                                                : {})}
                                        />
                                        {date && (
                                            <Typography variant="body2" color="text.secondary">
                                                {formatDate(date, i18n.language)}
                                            </Typography>
                                        )}
                                        {isGoLive && (
                                            <Chip
                                                label={t('about.changelogDiary.wentLive')}
                                                color="success"
                                                size="small"
                                                variant="outlined"
                                            />
                                        )}
                                        {isPredecessor && (
                                            <Chip label={t('about.changelogDiary.previousSite')} size="small" variant="outlined" />
                                        )}
                                    </Stack>

                                    {tags && tags.length > 0 && (
                                        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
                                            {tags.map(tag => (
                                                <Chip
                                                    key={tag}
                                                    label={t(`about.changelogDiary.tags.${tag}`)}
                                                    size="small"
                                                    variant="outlined"
                                                />
                                            ))}
                                        </Stack>
                                    )}

                                    <Divider sx={{ my: 1.5 }} />

                                    <Typography variant="subtitle1" fontWeight={700} gutterBottom>
                                        {t(`about.changelog.${key}.title`)}
                                    </Typography>
                                    <Typography variant="body2" color="text.secondary">
                                        {t(`about.changelog.${key}.description`)}
                                    </Typography>
                                </Paper>
                            );
                        })}
                    </Stack>
                )}
            </Container>
        </Layout>
    );
}
