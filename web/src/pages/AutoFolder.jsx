import { FileBrowser } from '../components/FileBrowser.jsx';

const FOLDER_TYPES = {
  photos: 'image',
  videos: 'video',
  documents: 'document',
  audio: 'audio',
};

/**
 * Category views show every file of a kind across the cloud, including files
 * that existed before automatic filing was enabled. New uploads are still
 * stored in the matching Photos/Videos/Documents/Audio folder on the server.
 */
export function AutoFolder({ type }) {
  const kind = FOLDER_TYPES[type] || FOLDER_TYPES.photos;

  return <FileBrowser key={kind} mode="kind" query={{ kind }} />;
}
