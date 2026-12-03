import React from 'react';
import { Button } from 'dsh-ui-kit';
import { PickerEmptyBase } from 'dsh-ui-kit/picker-primitives';

export function PickerEmpty(props) {
  return <PickerEmptyBase ButtonComponent={Button} {...props} />;
}
