import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SalesInventoryFields from './SalesInventoryFields';
import { linkSalesInventory } from '../../services/salesOrderApi';

jest.mock('../../services/salesOrderApi', () => ({ linkSalesInventory: jest.fn() }));

const data = {
  paymentMethod: 'cod', paymentStatus: 'unpaid', canSelectInventory: true,
  physicalDetails: [
    { detailId: 'line-1', name: 'Áo', sku: 'AO-M', quantity: 2 },
    { detailId: 'line-2', name: 'Quần', sku: 'QUAN-L', quantity: 1 },
  ],
  physicalItems: [], inventoryReady: false,
};

beforeEach(() => { jest.clearAllMocks(); linkSalesInventory.mockResolvedValue({ success: true }); });

test('unpaid COD allows entering itemCode for each line and submits the exact codes', async () => {
  const run = jest.fn(action => action());
  render(<SalesInventoryFields orderId="sale-1" data={data} run={run} />);
  const inputs = screen.getAllByRole('textbox');
  const button = screen.getByRole('button', { name: 'Xác nhận đúng hiện vật' });
  expect(button.disabled).toBe(true);
  fireEvent.change(inputs[0], { target: { value: ' ITEM-2, ITEM-3 ' } });
  expect(button.disabled).toBe(true);
  fireEvent.change(inputs[1], { target: { value: 'ITEM-8' } });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(linkSalesInventory).toHaveBeenCalledWith('sale-1', [
    { detailId: 'line-1', itemCodes: ['ITEM-2', 'ITEM-3'] },
    { detailId: 'line-2', itemCodes: ['ITEM-8'] },
  ]));
});

test('duplicate codes across lines and excess quantity block confirmation', () => {
  render(<SalesInventoryFields orderId="sale-1" data={data} run={jest.fn()} />);
  const inputs = screen.getAllByRole('textbox');
  const button = screen.getByRole('button');
  fireEvent.change(inputs[0], { target: { value: 'A, B' } });
  fireEvent.change(inputs[1], { target: { value: ' A ' } });
  expect(button.disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toMatch(/trùng/);
  fireEvent.change(inputs[1], { target: { value: 'C, D' } });
  expect(button.disabled).toBe(true);
  expect(linkSalesInventory).not.toHaveBeenCalled();
});

test('confirmed selection stays visible after refresh and cannot be replaced', () => {
  const selected = { ...data, inventoryReady: true, physicalItems: [
    { detailId: 'line-1', itemId: '2', itemCode: 'ITEM-2' },
    { detailId: 'line-1', itemId: '3', itemCode: 'ITEM-3' },
    { detailId: 'line-2', itemId: '8', itemCode: 'ITEM-8' },
  ] };
  const { rerender } = render(<SalesInventoryFields orderId="sale-1" data={data} />);
  rerender(<SalesInventoryFields orderId="sale-1" data={selected} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByText(/ITEM-2, ITEM-3/)).toBeTruthy();
  expect(screen.getByRole('status').textContent).toMatch(/đủ hiện vật/);
});

test('read-only and unavailable selection states do not expose confirmation', () => {
  const { rerender } = render(<SalesInventoryFields orderId="sale-1" data={data} readOnly />);
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<SalesInventoryFields orderId="sale-1" data={{ ...data, canSelectInventory: false }} />);
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('busy state prevents duplicate submissions', () => {
  const { rerender } = render(<SalesInventoryFields orderId="sale-1" data={data} />);
  const inputs = screen.getAllByRole('textbox');
  fireEvent.change(inputs[0], { target: { value: 'A, B' } });
  fireEvent.change(inputs[1], { target: { value: 'C' } });
  rerender(<SalesInventoryFields orderId="sale-1" data={data} busy />);
  expect(screen.getByRole('button').disabled).toBe(true);
  expect(inputs.every(input => input.disabled)).toBe(true);
});
