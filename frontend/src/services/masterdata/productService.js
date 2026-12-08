import { createCrudService } from '../../generic/createCrudService';
import api from '../api';

const PATH = '/warehouse/masterdata/products';

const productService = {
  ...createCrudService(PATH),
  /** Tải một file ảnh lên Cloudinary qua backend, trả về URL để lưu cùng sản phẩm. */
  uploadImage: async (file) => {
    const body = new FormData();
    body.append('file', file);
    return (await api.post(`${PATH}/images`, body)).data.url;
  },
};

export default productService;
