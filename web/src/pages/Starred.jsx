import { FileBrowser } from '../components/FileBrowser.jsx';

export function Starred() {
  return <FileBrowser mode="starred" query={{ starred: 1 }} />;
}
