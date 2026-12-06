import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Box, Typography, Paper, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, IconButton, Button, TextField, Chip, CircularProgress,
  InputAdornment,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import AddIcon from '@mui/icons-material/Add';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import { useTags, TagDto } from '../hooks/useTags';
import { apiFetch } from '../hooks/api';
import { usePageShortcuts, isDialogOpen } from '../hooks/usePageShortcuts';
import { useRowFocus } from '../hooks/useRowFocus';

interface TagManagementProps {
  onNotify: (message: React.ReactNode, severity?: 'success' | 'error') => void;
}

export default function TagManagement({ onNotify }: TagManagementProps) {
  const theme = useTheme();
  const navigate = useNavigate();
  const { tags, loading, refresh } = useTags();
  const [searchQuery, setSearchQuery] = useState('');

  const filteredTags = useMemo(() => {
    if (!searchQuery.trim()) return tags;
    const q = searchQuery.toLowerCase();
    return tags.filter(t => t.name.toLowerCase().includes(q) || t.slug.toLowerCase().includes(q));
  }, [tags, searchQuery]);

  const openCreate = () => navigate('/tags/new');
  const openEditTag = (tag: TagDto) => navigate(`/tags/${tag.slug}`);

  usePageShortcuts([
    { key: 'n', alt: true, skip: isDialogOpen, handler: openCreate },
  ]);

  // j/k row focus + Enter/o to open the tag's detail page — scrolled into view
  // whenever it changes, same pattern as OrganizersPage/PhotographersPage.
  const { focusedIndex: focusedTagIndex } = useRowFocus(filteredTags, openEditTag);
  const focusedTagRowRef = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    focusedTagRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [focusedTagIndex]);

  const handleDelete = async (tag: TagDto) => {
    if (!confirm(`Delete tag "${tag.name}"? It will be removed from ${tag.trailCount} trail(s) and ${tag.eventCount} event(s).`)) return;
    try {
      await apiFetch(`/api/v1/admin/tags/${tag.id}`, { method: 'DELETE' });
      onNotify(`Tag "${tag.name}" deleted`, 'success');
      refresh();
    } catch {
      onNotify('Failed to delete tag', 'error');
    }
  };

  if (loading) {
    return <Box sx={{ p: 3 }}><CircularProgress /></Box>;
  }

  return (
    <Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <Typography variant="h5" fontWeight="bold">Tags</Typography>
          <Chip label={searchQuery.trim() ? `${filteredTags.length} / ${tags.length}` : tags.length} size="small" />
        </Box>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          <TextField
            size="small"
            placeholder="Search tags…"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            sx={{ width: 200 }}
            InputProps={{
              startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment>,
              endAdornment: searchQuery ? (
                <InputAdornment position="end">
                  <IconButton size="small" aria-label="Clear search" onClick={() => setSearchQuery('')}><ClearIcon fontSize="small" /></IconButton>
                </InputAdornment>
              ) : undefined,
            }}
          />
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={openCreate}
          >
            New Tag
          </Button>
        </Box>
      </Box>

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Tag</TableCell>
              <TableCell>Slug</TableCell>
              <TableCell align="center">Trails</TableCell>
              <TableCell align="center">Events</TableCell>
              <TableCell align="right" width={100}>Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {filteredTags.map((tag, idx) => (
              <TableRow
                key={tag.id}
                ref={idx === focusedTagIndex ? focusedTagRowRef : undefined}
                sx={(theme) => ({
                  ...(idx === focusedTagIndex && { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 }),
                })}
              >
                <TableCell>
                  <Chip
                    label={tag.name}
                    sx={{ backgroundColor: tag.color || undefined, color: tag.color ? theme.palette.getContrastText(tag.color) : undefined }}
                    variant={tag.color ? 'filled' : 'outlined'}
                  />
                </TableCell>
                <TableCell>{tag.slug}</TableCell>
                <TableCell align="center">{tag.trailCount}</TableCell>
                <TableCell align="center">{tag.eventCount}</TableCell>
                <TableCell align="right">
                  <IconButton size="small" onClick={() => openEditTag(tag)}>
                    <EditIcon fontSize="small" />
                  </IconButton>
                  <IconButton size="small" color="error" onClick={() => handleDelete(tag)}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            ))}
            {filteredTags.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} align="center">
                  <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
                    {searchQuery.trim() ? `No tags match "${searchQuery}"` : 'No tags yet. Create your first tag!'}
                  </Typography>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
}
