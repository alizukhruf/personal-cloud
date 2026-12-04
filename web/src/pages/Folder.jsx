import { useParams } from 'react-router-dom';
import { FileBrowser } from '../components/FileBrowser.jsx';

export function Folder() {
  const { id } = useParams();
  return <FileBrowser key={id} mode="browse" folderId={id} />;
}
