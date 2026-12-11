import React from 'react';
import { Alert, Box, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { LIMITS, TRANSLATION_LANGUAGES } from '../../../../utils/experienceForm';
import SectionCard from './SectionCard';
import FieldFooter from './FieldFooter';

const font = { fontFamily: 'Quicksand, sans-serif' };

const FIELDS = [
  { name: 'title', label: 'title', max: LIMITS.TITLE_MAX },
  { name: 'description', label: 'description', max: LIMITS.DESCRIPTION_MAX, multiline: true },
];

/**
 * The public Free Resources page of the website: the switch that puts this experience there, and its title and
 * description in the page's two languages (the app keeps using the ones under Details). The language boxes are
 * only shown when they matter: when the switch is on, or when something in them needs fixing.
 *
 * @param {{ isFreeResource: boolean, isPublished: boolean, translations: object, errors: object,
 *           onToggle: (name: string, value: boolean) => void,
 *           onChange: (language: string, name: string, value: string) => void }} props
 */
const ExperienceFreeResourceCard = ({ isFreeResource, isPublished, translations, errors, onToggle, onChange }) => {
  const theme = useTheme();
  const showTexts = isFreeResource || Object.keys(errors).some((key) => key.startsWith('translations.'));
  return (
    <SectionCard title="Free Resources page" note="The public page on the website, for people who have not paid.">
      <FormControlLabel
        sx={{ m: 0, width: '100%', justifyContent: 'space-between' }}
        labelPlacement="start"
        control={<Switch checked={isFreeResource} onChange={(event) => onToggle('isFreeResource', event.target.checked)} />}
        label={<Typography sx={{ ...font, fontWeight: 700 }}>Show on Free Resources</Typography>}
      />
      <Typography variant="body2" sx={{ ...font, color: theme.palette.text.secondary, mt: 0.5 }}>
        {isFreeResource
          ? 'Anyone who signs up with their email can watch these videos and print the printable, without paying.'
          : 'Off. Only signed-in families can see it.'}
      </Typography>
      {isFreeResource && !isPublished && (
        <Alert severity="info" sx={{ mt: 1.5, ...font }}>
          It appears on the page once it is also Published.
        </Alert>
      )}

      {showTexts && (
        <Box sx={{ mt: 2 }}>
          <Typography variant="body2" sx={{ ...font, color: theme.palette.text.secondary, mb: 1.5 }}>
            The website is in Portuguese and Spanish. Leave a box empty to use the title or description from Details
            (an empty Spanish box uses the Portuguese one first).
          </Typography>
          {TRANSLATION_LANGUAGES.map(({ code, name }) => (
            <Box key={code} sx={{ mb: 1 }}>
              {FIELDS.map((field) => {
                const id = `experience-${code}-${field.name}`;
                const error = errors[`translations.${code}.${field.name}`] || '';
                const value = translations[code][field.name];
                return (
                  <Box key={field.name} sx={{ mb: 1.5 }}>
                    <TextField
                      id={id}
                      label={`${name} ${field.label}`}
                      value={value}
                      onChange={(event) => onChange(code, field.name, event.target.value)}
                      error={Boolean(error)}
                      fullWidth
                      autoComplete="off"
                      multiline={field.multiline}
                      minRows={field.multiline ? 2 : undefined}
                      maxRows={field.multiline ? 6 : undefined}
                      inputProps={{ lang: code, 'aria-describedby': `${id}-note` }}
                    />
                    <FieldFooter id={`${id}-note`} error={error} length={value.trim().length} max={field.max} />
                  </Box>
                );
              })}
            </Box>
          ))}
        </Box>
      )}
    </SectionCard>
  );
};

export default React.memo(ExperienceFreeResourceCard);
