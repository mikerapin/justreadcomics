import { DEFAULT_COVER_IMAGE } from '../static/const';

interface ISeriesImage {
  coverUrl?: string;
  alt: string;
  style?: Record<string, string | number>;
  className?: string;
}

export const SeriesImage = ({ coverUrl, style, alt, className }: ISeriesImage) => (
  <img
    src={coverUrl || DEFAULT_COVER_IMAGE}
    alt={alt}
    className={`img-fluid${className ? ' ' + className : ''}`}
    style={style}
    onError={(e) => {
      e.currentTarget.onerror = null;
      e.currentTarget.src = DEFAULT_COVER_IMAGE;
    }}
  />
);
