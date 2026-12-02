import type { ServiceDef } from '@justreadcomics/common/dist/catalog';

import { DEFAULT_SERVICE_IMAGE } from '../static/const';

const SIZES = { xs: 24, sm: 40 };

export const ServiceLogo = ({ service, size = 'sm' }: { service: ServiceDef; size?: keyof typeof SIZES }) => (
  <img
    src={service.logo ?? DEFAULT_SERVICE_IMAGE}
    alt=""
    title={service.name}
    width={SIZES[size]}
    height={SIZES[size]}
    className="rounded-1 bg-white object-fit-contain"
  />
);
