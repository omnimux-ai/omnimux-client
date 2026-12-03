import React from 'react';
import { Button } from 'dsh-ui-kit';
import { PickerFooterBase } from 'dsh-ui-kit/picker-primitives';

export function PickerFooter(props) {
  return <PickerFooterBase ButtonComponent={Button} {...props} />;
}
