import React from 'react';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { SalesReturnWorkflow, RentalReturnWorkflow } from './ShipmentReturnModal';
import { getSalesReturnFlow, completeSalesReturn } from '../../services/salesOrderApi';
import { getRentalReturnFlow, completeRentalReturn } from '../../services/rentalReturnApi';

jest.mock('../../services/salesOrderApi', () => ({
  getSalesReturnFlow: jest.fn(), requestSalesReturn: jest.fn(), advanceSalesReturn: jest.fn(),
  completeSalesReturn: jest.fn(), uploadSalesEvidence: jest.fn(), linkSalesInventory: jest.fn(),
}));
jest.mock('../../services/rentalReturnApi', () => ({
  getRentalReturnFlow: jest.fn(), requestRentalReturn: jest.fn(), advanceRentalReturn: jest.fn(),
  completeRentalReturn: jest.fn(), uploadRentalEvidence: jest.fn(), linkRentalInventory: jest.fn(),
}));
jest.mock('../../services/shippingApi', () => ({ createReturnShipmentApi: jest.fn() }));

const makeFlow = () => ({
  orderCode: 'SALE-TEST', orderStatus: 'completed', returnStatus: 'received',
  canManage: true, completed: false, simulatorEnabled: false,
  customer: { name: 'Khách kiểm thử', phone: '', address: '' },
  shop: { name: 'Chi nhánh kiểm thử', phone: '', address: '' },
  items: [{ id: 'line-1', detailId: 'line-1', name: 'Áo vest', sku: 'VEST-M', quantity: 2 }],
  returnReceivedVideo: { url: '/test-video.mp4', uploadedAt: '2026-12-01T02:00:00Z' },
  videoPermissions: {},
  shipment: { _id: 'return-shipment', carrierName: 'Giao Hàng Nhanh', shipmentStatus: 'delivered',
    trackingCode: 'TEST-ONLY', statusHistory: [], isSimulated: false },
  salesInspection: { shippingRefundAmount: 30000, lines: [{
    detailId: 'line-1', name: 'Áo vest', quantity: 2,
    candidates: [
      { itemId: 'item-1', itemCode: 'VEST-M-001', baseAmount: 200000 },
      { itemId: 'item-2', itemCode: 'VEST-M-002', baseAmount: 200000 },
    ],
  }] },
});

beforeEach(() => {
  jest.clearAllMocks();
  getSalesReturnFlow.mockResolvedValue({ data: makeFlow() });
  completeSalesReturn.mockResolvedValue({ success: true, data: { refundedAmount: 380000 } });
});

const finishButton = () => screen.getByRole('button', { name: 'Hoàn tất trả hàng & hoàn tiền' });
const confirmation = () => screen.getByRole('checkbox', { name: /Đã kiểm tra và ghi nhận/ });
async function openSale(flow = makeFlow()) {
  getSalesReturnFlow.mockResolvedValue({ data: flow });
  render(<SalesReturnWorkflow show orderId="sale-1" onClose={jest.fn()} />);
  await screen.findByRole('heading', { name: 'Nghiệm thu 2 hiện vật trả hàng mua' });
  return [1, 2].map(number => within(screen.getByRole('region', { name: `Áo vest — món ${number}` })));
}
function inspect(fields, itemId, result) {
  fireEvent.change(fields.getByRole('combobox', { name: 'Mã hiện vật đã bán trong đơn' }), { target: { value: itemId } });
  fireEvent.change(fields.getByRole('combobox', { name: 'Tình trạng hiện vật' }), { target: { value: result } });
}

test('shows sales inspection when GHN return is delivered even with simulator disabled', async () => {
  render(<SalesReturnWorkflow show orderId="sale-1" onClose={jest.fn()} />);
  expect(await screen.findByRole('heading', { name: 'Nghiệm thu 2 hiện vật trả hàng mua' })).toBeTruthy();
});

test('calculates each item, total damage and shipping refund, then submits exact inspection data', async () => {
  const [first, second] = await openSale();
  expect(finishButton().disabled).toBe(true);
  inspect(first, 'item-1', 'ok');
  inspect(second, 'item-2', 'needs_service');
  fireEvent.change(second.getByRole('spinbutton', { name: 'Mức khấu trừ (%)' }), { target: { value: '25' } });
  expect(second.getByText('Khấu trừ: 50.000đ · Hoàn: 150.000đ')).toBeTruthy();
  const summary = within(screen.getByRole('region', { name: 'Tạm tính hoàn tiền' }));
  for (const amount of ['400.000đ', '50.000đ', '30.000đ', '380.000đ']) {
    expect(summary.getByText(amount)).toBeTruthy();
  }
  expect(finishButton().disabled).toBe(true);
  fireEvent.click(confirmation());
  expect(finishButton().disabled).toBe(false);
  fireEvent.click(finishButton());
  await waitFor(() => expect(completeSalesReturn).toHaveBeenCalledWith('sale-1', {
    shipmentId: 'return-shipment', inspections: [
      { detailId: 'line-1', itemId: 'item-1', inspectionResult: 'ok', damageMode: 'fixed', damageValue: 0, expectedBaseValue: 200000, note: '' },
      { detailId: 'line-1', itemId: 'item-2', inspectionResult: 'needs_service', damageMode: 'percentage', damageValue: '25', expectedBaseValue: 200000, note: '' },
    ],
  }));
  expect(completeRentalReturn).not.toHaveBeenCalled();
});

test('fixed damage uses VND and changing the amount resets confirmation', async () => {
  const [first, second] = await openSale();
  inspect(first, 'item-1', 'ok');
  inspect(second, 'item-2', 'needs_service');
  fireEvent.change(second.getByRole('combobox', { name: 'Cách tính khấu trừ' }), { target: { value: 'fixed' } });
  const amount = second.getByRole('spinbutton', { name: 'Mức khấu trừ (VND)' });
  fireEvent.change(amount, { target: { value: '30000' } });
  expect(second.getByText('Khấu trừ: 30.000đ · Hoàn: 170.000đ')).toBeTruthy();
  fireEvent.click(confirmation());
  expect(finishButton().disabled).toBe(false);
  fireEvent.change(amount, { target: { value: '40000' } });
  expect(confirmation().checked).toBe(false);
  expect(finishButton().disabled).toBe(true);
  expect(within(screen.getByRole('region', { name: 'Tạm tính hoàn tiền' })).getByText('390.000đ')).toBeTruthy();
});

test('cannot confirm duplicate items or damage exceeding the paid amount', async () => {
  const [first, second] = await openSale();
  inspect(first, 'item-1', 'ok');
  expect(second.getByRole('option', { name: 'VEST-M-001' }).disabled).toBe(true);
  // Even an invalid selection injected into the form must not enable completion.
  inspect(second, 'item-1', 'ok');
  fireEvent.click(confirmation());
  expect(finishButton().disabled).toBe(true);
  expect(screen.getByText(/mã hiện vật bị trùng/)).toBeTruthy();
  inspect(second, 'item-2', 'needs_service');
  fireEvent.change(second.getByRole('spinbutton'), { target: { value: '101' } });
  fireEvent.click(confirmation());
  expect(finishButton().disabled).toBe(true);
  fireEvent.change(second.getByRole('combobox', { name: 'Cách tính khấu trừ' }), { target: { value: 'fixed' } });
  fireEvent.change(second.getByRole('spinbutton'), { target: { value: '200001' } });
  fireEvent.click(confirmation());
  expect(finishButton().disabled).toBe(true);
  expect(screen.queryByRole('region', { name: 'Tạm tính hoàn tiền' })).toBeNull();
  expect(completeSalesReturn).not.toHaveBeenCalled();
});

test('inspection still requires the shop receiving video before refund', async () => {
  const [first, second] = await openSale({ ...makeFlow(), returnReceivedVideo: null });
  inspect(first, 'item-1', 'ok');
  inspect(second, 'item-2', 'ok');
  fireEvent.click(confirmation());
  expect(finishButton().disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toMatch(/Shop cần tải video nhận hàng trả/);
});

test('missing inventory data shows the API error and blocks completion', async () => {
  getSalesReturnFlow.mockResolvedValue({ data: {
    ...makeFlow(), salesInspection: null, inspectionError: 'Đơn chưa có đủ mã hiện vật đã bán; cần đối soát.',
  } });
  render(<SalesReturnWorkflow show orderId="sale-1" onClose={jest.fn()} />);
  expect(await screen.findByText(/Đơn chưa có đủ mã hiện vật đã bán/)).toBeTruthy();
  fireEvent.click(confirmation());
  expect(finishButton().disabled).toBe(true);
});

test.each([
  ['read-only', { readOnly: true }, {}],
  ['not a branch manager', {}, { canManage: false }],
  ['shipment not delivered', {}, { shipment: { ...makeFlow().shipment, shipmentStatus: 'shipped' } }],
  ['already completed', {}, { completed: true, refundedAmount: 380000 }],
])('does not expose editable inspection for %s', async (label, props, changes) => {
  getSalesReturnFlow.mockResolvedValue({ data: { ...makeFlow(), ...changes } });
  render(<SalesReturnWorkflow show orderId="sale-1" onClose={jest.fn()} {...props} />);
  await screen.findByRole('heading', { name: 'Video trả đồ và nhận đồ trả' });
  expect(screen.queryByRole('heading', { name: /Nghiệm thu .*hiện vật trả hàng mua/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Hoàn tất trả hàng & hoàn tiền' })).toBeNull();
});

test('rental inspection remains available and does not render sales refund fields', async () => {
  const rental = { ...makeFlow(), salesInspection: null,
    physicalDetails: [{ detailId: 'line-1', quantity: 2 }],
    physicalItems: [1, 2].map(number => ({ itemId: `item-${number}`, detailId: 'line-1', itemCode: `RENT-${number}`, status: 'handed_over' })),
    items: [{ ...makeFlow().items[0], depositPerUnit: 100000, compensationValuePerUnit: 200000 }],
  };
  getRentalReturnFlow.mockResolvedValue({ data: rental });
  render(<RentalReturnWorkflow show orderId="rental-1" onClose={jest.fn()} />);
  expect(await screen.findByRole('heading', { name: 'Nghiệm thu 2 hiện vật của đợt trả' })).toBeTruthy();
  expect(screen.getAllByRole('combobox', { name: 'Mã hiện vật trả đợt này' })).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Hoàn tất trả đồ & hoàn cọc' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Tạm tính hoàn tiền' })).toBeNull();
});
