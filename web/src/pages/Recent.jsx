import { FileBrowser } from '../components/FileBrowser.jsx';

export function Recent() {
  return <FileBrowser mode="recent" query={{ recent: 1 }} />;
}
