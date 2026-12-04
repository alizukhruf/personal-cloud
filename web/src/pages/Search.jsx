import { useSearchParams } from 'react-router-dom';
import { FileBrowser } from '../components/FileBrowser.jsx';

export function Search() {
  const [params] = useSearchParams();
  const q = (params.get('q') || '').trim();
  return <FileBrowser key={q} mode="search" query={q ? { q } : {}} />;
}
